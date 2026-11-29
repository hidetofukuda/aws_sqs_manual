# SQS → Lambda → DynamoDB 条件付き書き込みと DLQ 動作確認手順

`cdk-app` を自分の AWS アカウント（dev）にデプロイし、次の動きを実際に確認するための手順です。

1. SQS に注文メッセージを送る
2. Lambda が DynamoDB に **条件付き書き込み**（同じ注文 ID がまだ無いときだけ書き込む）を行う
3. 条件に引っかかった、またはメッセージが壊れていた場合はエラー扱いにする
4. SQS が再配信を `maxReceiveCount`（dev は 3 回）まで繰り返し、超えたら **DLQ に移る**

CDK コマンドの基本は [cdk-操作マニュアル.md](cdk-操作マニュアル.md) を参照してください。

## 0. 全体像

```text
 aws sqs send-message
        │
        ▼
 ┌──────────────┐  受信(バッチ最大10件)  ┌────────────┐  PutItem + 条件式   ┌──────────────┐
 │ dev-ingest   │ ─────────────────────▶ │ Consumer   │ ──────────────────▶ │ dev-orders   │
 │ (SQS)        │ ◀───────────────────── │ (Lambda)   │                     │ (DynamoDB)   │
 └──────────────┘  失敗した messageId     └────────────┘                     └──────────────┘
        │          だけを返す(batchItemFailures)
        │ 受信回数が 3 回を超えたら移動
        ▼
 ┌──────────────┐        ┌──────────────────────┐
 │ dev-ingest-  │ ─────▶ │ DlqAlarm             │ 1件以上でALARM
 │ dlq (SQS)    │        │ (CloudWatch Alarm)   │
 └──────────────┘        └──────────────────────┘
```

すでにコード側で用意済みのもの（変更不要）:

| 場所 | 内容 |
| --- | --- |
| [lib/constructs/queue-with-dlq.ts](../cdk-app/lib/constructs/queue-with-dlq.ts) | 本体キュー + DLQ（`maxReceiveCount` 指定）+ DLQ 監視アラーム |
| [lib/app-stack.ts](../cdk-app/lib/app-stack.ts) | DynamoDB テーブル `dev-orders`（キーは `pk`）、Lambda、SQS イベントソース（`reportBatchItemFailures: true`）、テーブルへの書き込み権限 |
| [lib/config.ts](../cdk-app/lib/config.ts) | dev のアカウント ID・リージョン・`maxReceiveCount: 3` |

これから変更するのは次の 2 ファイルだけです。

| ファイル | 変更内容 |
| --- | --- |
| [lambda/consumer/index.ts](../cdk-app/lambda/consumer/index.ts) | ログを出すだけの処理を「条件付き書き込み + 失敗を SQS に報告」に書き換える |
| [lib/app-stack.ts](../cdk-app/lib/app-stack.ts) | ① Lambda ランタイムを Node.js 24 に上げる ② 動作確認で使う値を `CfnOutput` で出力する |

## 1. 事前準備

### 1.1 ログインとアカウント確認

```bash
aws sso login --profile <プロファイル名>
export AWS_PROFILE=<プロファイル名>
export AWS_REGION=ap-northeast-1

aws sts get-caller-identity
```

`Account` が [lib/config.ts](../cdk-app/lib/config.ts) の `devConfig.account` と一致していることを確認します。違うアカウントならここで止めます。

### 1.2 bootstrap 済みか確認

```bash
aws cloudformation describe-stacks --stack-name CDKToolkit --query "Stacks[0].StackStatus"
```

`CREATE_COMPLETE` などが返れば済んでいます。`does not exist` と出たら初回だけ実行します。

```bash
cd cdk-app
npx cdk bootstrap aws://<ACCOUNT_ID>/ap-northeast-1
```

## 2. ソースコードの変更

### 2.1 Lambda ハンドラーを条件付き書き込みにする

対象: [lambda/consumer/index.ts](../cdk-app/lambda/consumer/index.ts)（ファイル全体を置き換え）

**変更前**: メッセージ本文をログに出し、常に `batchItemFailures: []`（全件成功）を返すだけ。

**変更後**:

```ts
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb';
import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';

// クライアントはハンドラーの外で作り、ウォームスタート時に再利用する
const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME!;

interface OrderMessage {
  orderId: string;
  amount: number;
}

// 本文を検証する。形式が違えば例外を投げ、失敗として扱う
const parseOrder = (record: SQSRecord): OrderMessage => {
  const body = JSON.parse(record.body);
  if (typeof body?.orderId !== 'string' || typeof body?.amount !== 'number') {
    throw new Error('Invalid message: orderId(string) and amount(number) are required');
  }
  return { orderId: body.orderId, amount: body.amount };
};

const writeOrder = async (order: OrderMessage, record: SQSRecord): Promise<void> => {
  try {
    await client.send(
      new PutItemCommand({
        TableName: TABLE_NAME,
        Item: {
          pk: { S: `ORDER#${order.orderId}` },
          amount: { N: String(order.amount) },
          messageId: { S: record.messageId },
          createdAt: { S: new Date().toISOString() },
        },
        // 条件: 同じ pk の項目がまだ存在しないときだけ書き込む
        ConditionExpression: 'attribute_not_exists(pk)',
        // 条件に失敗したとき、既存の項目を例外に含めて返してもらう
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (err) {
    // 同じメッセージの再配信（前回は書き込めたが、その後に失敗した等）なら成功扱いにする
    if (err instanceof ConditionalCheckFailedException && err.Item?.messageId?.S === record.messageId) {
      console.log(JSON.stringify({ level: 'INFO', msg: 'already written by this message', messageId: record.messageId }));
      return;
    }
    throw err;
  }
};

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchItemFailure[] = [];

  for (const record of event.Records) {
    try {
      const order = parseOrder(record);
      await writeOrder(order, record);
      console.log(JSON.stringify({ level: 'INFO', msg: 'written', messageId: record.messageId, orderId: order.orderId }));
    } catch (err) {
      const reason = err instanceof ConditionalCheckFailedException ? 'DUPLICATE_ORDER' : 'PROCESSING_ERROR';
      console.error(
        JSON.stringify({
          level: 'ERROR',
          reason,
          messageId: record.messageId,
          receiveCount: record.attributes.ApproximateReceiveCount,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      // 失敗したメッセージだけを SQS に返す。これが再配信 → DLQ 移動のきっかけになる
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};
```

**ポイント**

| 箇所 | 何をしているか |
| --- | --- |
| `ConditionExpression: 'attribute_not_exists(pk)'` | 「この `pk` の項目がまだ無い」ときだけ書き込む。既にあれば DynamoDB が `ConditionalCheckFailedException` を返し、書き込みは行われない |
| `ReturnValuesOnConditionCheckFailure: 'ALL_OLD'` | 条件失敗時に既存項目を返してもらう。既存項目の `messageId` が今回と同じなら「自分の再配信」なので成功扱いにする（SQS は同じメッセージを 2 回以上届けることがあるため） |
| `batchItemFailures.push(...)` | 失敗したメッセージ ID だけを返す。成功分は SQS から削除され、失敗分だけが可視性タイムアウト後に再配信される |
| `receiveCount` のログ | 何回目の受信かが分かる。3 回失敗した後、次の受信のタイミングで DLQ に移る |

> **注意**: 例外を `throw` してハンドラーごと失敗させると、同じバッチの成功分まで再配信されます。`reportBatchItemFailures: true` を有効にしているので、必ず `batchItemFailures` で返します。

### 2.2 スタック定義を 2 か所変更する

対象: [lib/app-stack.ts](../cdk-app/lib/app-stack.ts)

#### ① Lambda ランタイムを Node.js 24 に上げる

現状の `NODEJS_22_X` のままだと、cdk-nag の `AwsSolutions-L1`（最新ランタイムを使っていない）で `cdk synth` / `cdk deploy` がエラーになります。

```diff
     const consumer = new NodejsFunction(this, 'Consumer', {
       entry: 'lambda/consumer/index.ts',
-      runtime: lambda.Runtime.NODEJS_22_X,
+      runtime: lambda.Runtime.NODEJS_24_X,
       timeout: fnTimeout,
```

#### ② 動作確認で使う値を出力する

キュー URL やロググループ名は自動生成される部分があるため、デプロイ後に CLI で取り出せるよう `CfnOutput` で出力します。

import に `CfnOutput` を追加します。

```diff
-import { Duration, Stack, StackProps, Validations } from 'aws-cdk-lib';
+import { CfnOutput, Duration, Stack, StackProps, Validations } from 'aws-cdk-lib';
```

コンストラクタの末尾（`Validations.of(consumer).acknowledge(...)` の後）に追加します。

```ts
    new CfnOutput(this, 'IngestQueueUrl', { value: ingest.queue.queueUrl });
    new CfnOutput(this, 'DlqUrl', { value: ingest.dlq.queueUrl });
    new CfnOutput(this, 'DlqArn', { value: ingest.dlq.queueArn });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'ConsumerLogGroupName', { value: logGroup.logGroupName });
    new CfnOutput(this, 'DlqAlarmName', { value: ingest.dlqAlarm.alarmName });
```

権限（`table.grantWriteData(consumer)`）には `PutItem` が含まれるので、追加の IAM 設定は不要です。

## 3. デプロイ

```bash
cd cdk-app
npx cdk synth 'dev/*'   # cdk-nag のチェックが通るか確認（ERROR が出なければ OK）
npx cdk diff 'dev/*'    # 何が作られる/変わるかを確認
npx cdk deploy 'dev/*' --outputs-file outputs.json
```

- IAM の変更確認が出たら内容を見て `y` を入力します。
- prd の `account` は `222222222222` のダミーですが、デプロイ対象は `dev/*` だけなので影響しません。

出力値をシェル変数に入れておきます（CloudFormation 上のスタック名は `dev-App` です）。

```bash
get_out() {
  aws cloudformation describe-stacks --stack-name dev-App \
    --query "Stacks[0].Outputs[?starts_with(OutputKey, '$1')].OutputValue" --output text
}
QUEUE_URL=$(get_out IngestQueueUrl)
DLQ_URL=$(get_out DlqUrl)
DLQ_ARN=$(get_out DlqArn)
TABLE=$(get_out TableName)
LOG_GROUP=$(get_out ConsumerLogGroupName)
ALARM=$(get_out DlqAlarmName)
echo "$QUEUE_URL / $DLQ_URL / $TABLE / $LOG_GROUP / $ALARM"
```

> `CfnOutput` の OutputKey にはハッシュが付くことがあるため、`starts_with` で前方一致させています。

別ターミナルで Lambda のログを流しておくと、以降の確認がしやすくなります。

```bash
aws logs tail "$LOG_GROUP" --follow --format short
```

## 4. 動作確認

### 4.1 正常系: 書き込みが成功する

```bash
aws sqs send-message --queue-url "$QUEUE_URL" \
  --message-body '{"orderId":"001","amount":1000}'
```

数秒後に確認します。

```bash
aws dynamodb get-item --table-name "$TABLE" --key '{"pk":{"S":"ORDER#001"}}'
```

**期待結果**: `Item` が返る。ログに `"msg":"written"` が出る。DLQ は 0 件のまま。

### 4.2 異常系 1: 同じ注文 ID を再送 → 条件付き書き込みが失敗 → DLQ

同じ `orderId` で別のメッセージを送ります（`messageId` は SQS が新しく採番するので、再配信ではなく「重複注文」と判定されます）。

```bash
aws sqs send-message --queue-url "$QUEUE_URL" \
  --message-body '{"orderId":"001","amount":9999}'
```

**期待される流れ**

| 時刻の目安 | 起きること | ログ |
| --- | --- | --- |
| 0 分 | 1 回目の受信 → 条件失敗 → 失敗として返す | `"reason":"DUPLICATE_ORDER"`, `"receiveCount":"1"` |
| 約 3 分後 | 可視性タイムアウト（180 秒）明けに 2 回目 | `"receiveCount":"2"` |
| 約 6 分後 | 3 回目 | `"receiveCount":"3"` |
| 約 9 分後 | 受信回数が `maxReceiveCount`(3) を超えるため、Lambda には渡らず DLQ へ移動 | ログは出ない |

> 可視性タイムアウトは Lambda タイムアウト 30 秒 × 6 = 180 秒（AWS 推奨値）で設定されているため、DLQ に落ちるまで 10 分弱かかります。

DynamoDB の値が上書きされていないことも確認します。

```bash
aws dynamodb get-item --table-name "$TABLE" --key '{"pk":{"S":"ORDER#001"}}' \
  --query "Item.amount.N"
```

**期待結果**: `"1000"` のまま（`9999` にはならない）。

### 4.3 異常系 2: 壊れたメッセージ → DLQ

```bash
aws sqs send-message --queue-url "$QUEUE_URL" --message-body 'not-json'
aws sqs send-message --queue-url "$QUEUE_URL" --message-body '{"orderId":"002"}'
```

**期待結果**: ログに `"reason":"PROCESSING_ERROR"` が出て、4.2 と同じく約 9 分後に DLQ へ移る。

### 4.4 DLQ の中身を確認する

件数を確認します（4.2 と 4.3 を両方やっていれば 3 件）。

```bash
aws sqs get-queue-attributes --queue-url "$DLQ_URL" \
  --attribute-names ApproximateNumberOfMessages
```

中身を覗きます（削除はしません。30 秒後に DLQ 上で再び見える状態に戻ります）。

```bash
aws sqs receive-message --queue-url "$DLQ_URL" \
  --max-number-of-messages 10 --visibility-timeout 30 \
  --attribute-names ApproximateReceiveCount \
  --query "Messages[].{id:MessageId,body:Body,receiveCount:Attributes.ApproximateReceiveCount}"
```

**期待結果**: 送った本文が並び、`receiveCount` は 4〜5 前後（本体キューでの受信回数を引き継ぎ、覗くたびに +1 される）。

> **注意**
>
> - `--visibility-timeout 0` にすると、受信したメッセージがすぐ再び見える状態に戻るため、**1 回の取得で同じメッセージが何度も返ってくる**ことがあります（そのたびに `receiveCount` も増える）。同じメッセージかどうかは `id`（MessageId）で見分けます。
> - 件数は `receive-message` ではなく、上の `get-queue-attributes`（`ApproximateNumberOfMessages`）で確認します。
> - DLQ 自体には `maxReceiveCount` を設定していないので、何回覗いてもさらに別のキューへ移ることはありません。

### 4.5 DLQ アラームを確認する

```bash
aws cloudwatch describe-alarms --alarm-names "$ALARM" \
  --query "MetricAlarms[0].{state:StateValue,reason:StateReason}"
```

**期待結果**: DLQ にメッセージがあれば、1〜2 分で `ALARM` になる。

> 現在のアラームには通知先（SNS など）を付けていないため、状態が変わるだけでメール等は届きません。

## 5. （任意）DLQ から本体キューへ戻す（再処理）

原因を取り除いてから戻すのが前提です。例えば 4.2 の重複注文を「正しい注文として処理し直したい」なら、先に既存項目を消してから戻します。

```bash
aws dynamodb delete-item --table-name "$TABLE" --key '{"pk":{"S":"ORDER#001"}}'

# DLQ の全メッセージを、元のキュー（dev-ingest）へ戻す
aws sqs start-message-move-task --source-arn "$DLQ_ARN"

# 進捗確認
aws sqs list-message-move-tasks --source-arn "$DLQ_ARN"
```

- 戻すと本体キューの受信回数はリセットされ、Lambda で再処理されます。
- 4.3 の壊れたメッセージは何度戻しても失敗し、再び DLQ に落ちます。不要なら DLQ から削除します（`aws sqs purge-queue --queue-url "$DLQ_URL"` は DLQ を全件削除するので注意）。

## 6. 後片付け

```bash
cd cdk-app
npx cdk destroy 'dev/*'
```

dev は `removalPolicy: DESTROY` なので、テーブル・ロググループ・キューも削除されます。`outputs.json` は不要なら削除します（コミットしないこと）。

## 7. トラブルシューティング

| 症状 | 確認ポイント |
| --- | --- |
| `cdk synth` で `AwsSolutions-L1` の ERROR | 2.2 ① のランタイム変更が反映されているか |
| `cdk synth` で別の cdk-nag ERROR | 指摘を直すか、理由を書いて `Validations.of(...).acknowledge(...)` で抑制する |
| 正常系なのに DynamoDB に項目が無い | ログに `AccessDenied` が無いか、`TABLE_NAME` 環境変数がテーブル名と一致しているか |
| いつまでも DLQ に落ちない | 可視性タイムアウト 180 秒 × 3 回ぶん待ったか。ログの `receiveCount` が増えているか |
| 正常なメッセージまで再処理される | ハンドラー内で例外を外に投げていないか（`batchItemFailures` で返す） |
| ログが出ない | イベントソースマッピングが有効か: `aws lambda list-event-source-mappings --query "EventSourceMappings[].{state:State,arn:EventSourceArn}"` |

## 8. 本番に向けて検討すること

- **恒久的なエラーをリトライしない**: 重複注文や不正な形式は何度リトライしても成功しません。本番では、こうしたエラーは Lambda から直接 DLQ（または別の「隔離キュー」）へ送り、本体キューからは成功扱いで消す設計も検討します。今回は SQS の再配信 → DLQ 移動を確認するため、あえてリトライさせています。
- **アラームの通知先**: `DlqAlarm` に SNS トピックを付け、メールや Slack に通知します。
- **冪等性**: 今回は `messageId` で再配信を見分けていますが、送信側が同じ注文を別メッセージで送り直す場合は、送信側で冪等キー（注文 ID など）を付けて判定します。

## 参考資料

- [Amazon SQS で Lambda を使用する（部分的なバッチレスポンス）](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html)
- [Amazon SQS のデッドレターキュー](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html)
- [DynamoDB の条件式](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html)
- [DLQ リドライブ（StartMessageMoveTask）](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_StartMessageMoveTask.html)
