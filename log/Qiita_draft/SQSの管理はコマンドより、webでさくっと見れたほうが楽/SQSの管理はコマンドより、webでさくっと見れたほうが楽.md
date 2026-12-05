---
title: SQSの管理はコマンドより、webでさくっと見れたほうが楽
tags:
  - AWS
  - SQS
  - TypeScript
  - Hono
  - Node.js
private: true
updated_at: ''
id: null
organization_url_name: null
slide: false
ignorePublish: false
---
<!-- 上記のfront matterは Qiita CLI 用。Web エディタに貼る場合は削除し、タイトルとタグはフォームで入力する -->
<!-- TODO: 実装後、コード・スクリーンショット・実行結果を TODO の箇所に差し込む -->

## はじめに

SQS の DLQ（デッドレターキュー）に何が溜まっているかを確認するたびに、長い CLI コマンドを打っていました。件数を見るのに 1 コマンド、中身を見るのにオプションだらけの 1 コマンド、本体のキューに戻すのにまた 1 コマンド。チームの人に確認をお願いしようにも、「AWS にログインして、権限をもらって、このコマンドを打って……」と説明が長くなります。

本当は、**社内の VPN につながっていれば誰でもブラウザで開ける管理画面** を作りたかったのですが、VPC・ALB・DNS・証明書まで用意する時間が取れませんでした。そこで今回は、**手元の PC でだけ動く Web 画面** にとどめています。

正直なところ、作ってみると「サクッと」とはいきませんでした。SQS には「見るだけ」の API が無いなど、画面にしてはじめて気付いたこともあります。この記事では、そのあたりも含めてまとめます。

- 対象読者: SQS の DLQ を CLI やマネジメントコンソールで確認していて、もっと楽にしたい人
- この記事で分かること:
  - AWS SDK for JavaScript v3 と Hono で、ローカルで動く SQS 管理画面を作る方法
  - 件数の一覧、DLQ の中身の確認、DLQ から戻す・削除、テスト送信の実装
  - 「中身を見るだけ」でも受信回数が増えるなど、SQS ならではの注意点
  - 本当はやりたかった「VPN の中から開ける構成」の案
- 前提知識: TypeScript / Node.js の基本、AWS CLI（SSO）でログインできること、SQS と DLQ の基本

## 結論（先に要点）

- **まずはローカルで動かすのが現実的**: SSO でログインした認証情報をそのまま使えるので、認証の仕組みを作らずに済みます。`127.0.0.1` だけで待ち受ければ、外部に公開されることもありません。
- **SDK の 6 つの API で一通りそろう**: `ListQueues`、`GetQueueAttributes`、`ReceiveMessage`、`DeleteMessage`、`SendMessage`、`StartMessageMoveTask` で、件数・中身・削除・送信・戻すがすべてできます。
- **「見る」は DLQ だけにする**: SQS には「見るだけ」の API がありません。中身を見ると受信回数が増えるので、本体のキューで見ると Lambda の処理を邪魔したり、DLQ に移るきっかけになったりします。
- **チームで使うなら VPN の中に置きたい（今回は見送り）**: 社内向け（internal）の ALB + Lambda にすれば、VPN の中からだけ開けます。Hono で作っておけば、同じアプリを Lambda に載せ替えられます。

| やりたいこと | CLI | 自作の画面（今回） |
| --- | --- | --- |
| 件数を見る | `get-queue-attributes` をキューごとに実行 | 一覧で自動表示 |
| DLQ の中身を見る | `receive-message` + オプション 4 つ + `--query` | ボタン 1 つ |
| DLQ から戻す | `start-message-move-task --source-arn <ARN>` | ボタン 1 つ |
| 1 件だけ削除する | `receive-message` で受信ハンドルを取ってから `delete-message` | ボタン 1 つ |
| テスト送信 | `send-message --message-body '<JSON>'` | フォームに入力 |

## 環境

| 項目 | バージョン |
| --- | --- |
| OS | macOS |
| 言語 / フレームワーク | Node.js 24 / TypeScript ~7.0 / Hono <!-- TODO: バージョン --> |
| AWS SDK | @aws-sdk/client-sqs v3 <!-- TODO: バージョン --> |
| その他ツール | AWS CLI v2（SSO ログイン）、tsx |
| リージョン | ap-northeast-1（東京） |

## 背景・課題

### 管理したいキューの構成

以前の記事で作った、SQS → Lambda → DynamoDB の構成を題材にします。処理に 3 回失敗したメッセージは DLQ に移ります。

<!-- TODO: 前回の記事（DLQ に落ちるまでを観察した記事）を公開したらリンクを貼る -->

```text
 ┌──────────────┐        ┌────────────┐        ┌──────────────┐
 │ dev-ingest   │ ─────▶ │ Consumer   │ ─────▶ │ dev-orders   │
 │ (SQS)        │        │ (Lambda)   │        │ (DynamoDB)   │
 └──────────────┘        └────────────┘        └──────────────┘
        │ 3 回失敗したら移動
        ▼
 ┌──────────────┐
 │ dev-ingest-  │  ← ここに何が溜まっているかを確認したい
 │ dlq (SQS)    │
 └──────────────┘
```

### CLI だと何がしんどいのか

たとえば DLQ の中身を、削除せずに確認するだけでこうなります。

```bash
aws sqs receive-message --queue-url "$DLQ_URL" \
  --max-number-of-messages 10 --visibility-timeout 30 \
  --attribute-names ApproximateReceiveCount \
  --query "Messages[].{id:MessageId,body:Body,receiveCount:Attributes.ApproximateReceiveCount}"
```

実際に使っていて困ったことは次のとおりです。

- **事前準備が多い**: キューの URL や ARN をシェル変数に入れておかないと、コマンドが長くなりすぎる
- **オプションを間違えやすい**: `--visibility-timeout 0` にしたら、同じメッセージが何度も返ってきた
- **件数と中身で別のコマンドが要る**: 件数は `receive-message` ではなく `get-queue-attributes` で見る必要がある
- **1 件だけ消すのが面倒**: 先に受信して受信ハンドル（ReceiptHandle）を取り、それを使って削除する
- **チームの人に頼みにくい**: AWS のアカウント・権限・CLI の設定がそろっていないと、確認すらできない

### なぜマネジメントコンソールではなく自作なのか

マネジメントコンソールでも中身は見られます。ただし、使う人全員に AWS のアカウントと SQS の権限が必要です。また、「よく使う操作だけを 1 画面にまとめる」ことはできません。自作なら、自分たちのキューだけを並べ、必要な操作だけをボタンにできます。

### 本当は VPN の中から開けるようにしたかった

理想は、社内の VPN につながっている人なら誰でもブラウザで開ける画面でした。そうすれば、使う人に AWS の権限を配らなくて済みます。検討した構成は次のとおりです。

| 構成 | 手軽さ | 誰が使えるか | 今回 |
| --- | --- | --- | --- |
| **ローカルで動く画面** | ◎ 認証の仕組みが不要 | 自分の PC だけ | **採用** |
| 社内向け ALB + Lambda | △ VPC・ALB・DNS・証明書の準備が必要 | VPN につながっている人 | 本当はこれにしたかった |
| Lambda の Function URL | ○ CDK に追加するだけ | URL を知っている人（インターネットに公開される） | 削除ボタンがあるので見送り |
| プライベート API Gateway + VPC エンドポイント | △ DNS の設定がやや複雑 | VPN につながっている人 | 見送り |

社内向け ALB の構成は、VPC・サブネット・セキュリティグループ・Route 53 のプライベートホストゾーン・ACM の証明書と、準備するものが多く、今回は時間が足りませんでした。そこで、**まずはローカルで動くものを作り、あとで Lambda に載せ替えられる形にしておく** ことにしました。

## 解決方法

### 1. 全体像

```text
 ブラウザ ──▶ http://127.0.0.1:3000
                  │
                  ▼
        ┌───────────────────┐   AWS SDK v3    ┌──────────────┐
        │ ローカルの Node    │ ─────────────▶ │ SQS          │
        │ サーバー（Hono）   │  SSO の認証情報 │ 本体 / DLQ   │
        └───────────────────┘                 └──────────────┘
```

- 画面（HTML）と API を、同じ Hono のサーバーから返します
- 認証情報は `AWS_PROFILE` で指定した SSO のプロファイルを使います
- 待ち受けは `127.0.0.1` だけにし、同じ PC からしか開けないようにします

| API | メソッド | SQS の API | 用途 |
| --- | --- | --- | --- |
| `/api/queues` | GET | `ListQueues` + `GetQueueAttributes` | キューと件数の一覧 |
| `/api/queues/:name/messages` | GET | `ReceiveMessage` | DLQ の中身を見る |
| `/api/queues/:name/messages` | POST | `SendMessage` | テスト送信 |
| `/api/queues/:name/messages/:id` | DELETE | `ReceiveMessage` + `DeleteMessage` | 1 件削除 |
| `/api/queues/:name/redrive` | POST | `StartMessageMoveTask` | DLQ から本体のキューに戻す |

### 2. プロジェクトを作る（あとで Lambda に載せ替えられる形）

Hono は同じアプリを、ローカルの Node サーバーでも Lambda でも動かせます。アプリ本体と「入口」を分けておけば、あとで VPN の中に置くときに `lambda.ts` を足すだけで済みます。

```text
web-admin/
├── src/
│   ├── app.ts       … Hono のアプリ本体（ルーティング）
│   ├── sqs.ts       … SQS の操作
│   └── local.ts     … ローカル用の入口（@hono/node-server）
│                      ※ 将来ここに lambda.ts（hono/aws-lambda の handle）を足す
└── public/
    └── index.html   … 画面
```

<!-- TODO: 実装後にディレクトリ名・構成を確定させる -->

```bash
mkdir web-admin && cd web-admin
npm init -y
npm install hono @hono/node-server @aws-sdk/client-sqs
npm install -D typescript tsx @types/node
```

<!-- TODO: package.json の scripts（"dev": "tsx watch src/local.ts" など） -->

```ts:src/local.ts
// TODO: serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 3000 })
```

### 3. 件数の一覧を作る

キュー名の前方一致（`dev-`）で対象のキューだけを取り出し、それぞれの件数を取得します。

| 属性 | 意味 |
| --- | --- |
| `ApproximateNumberOfMessages` | 利用可能なメッセージ数（受信できる状態） |
| `ApproximateNumberOfMessagesNotVisible` | 処理中のメッセージ数（誰かが受信して、可視性タイムアウト中） |
| `RedrivePolicy` | DLQ が設定されているか。あれば本体のキュー、無ければ DLQ と判断できる |

```ts:src/sqs.ts
// TODO: ListQueues（QueueNamePrefix: 'dev-'）と GetQueueAttributes で件数を返す処理
```

:::note info
件数は「おおよその値（Approximate）」です。送った直後や処理中は、少しずれることがあります。
:::

### 4. DLQ の中身を見る

```ts:src/sqs.ts
// TODO: ReceiveMessage（VisibilityTimeout: 30, MaxNumberOfMessages: 10,
//       MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp']）
```

ポイント:

- `VisibilityTimeout: 30` にして、見たメッセージが 30 秒後に DLQ 上で見える状態に戻るようにする（削除はしない）
- 同じメッセージが重複して返ってくることがあるので、`MessageId` で重複を取り除いてから画面に返す
- 本文が JSON なら整形して表示する

:::note warn
SQS には「見るだけ」の API がありません。`ReceiveMessage` で見るたびに受信回数（`ApproximateReceiveCount`）が 1 増え、30 秒間は他から見えなくなります。そのため、この画面で中身を見られるのは **DLQ だけ** にしました。本体のキューで見ると、Lambda が処理できなくなったり、受信回数が増えて DLQ に移るきっかけになったりします。
:::

### 5. DLQ から戻す・削除する

**全件を本体のキューに戻す**: `StartMessageMoveTask` に DLQ の ARN を渡します。戻し先を指定しなければ、元のキューに戻ります。

```ts:src/sqs.ts
// TODO: StartMessageMoveTask（SourceArn: DLQ の ARN）と、進捗確認の ListMessageMoveTasks
```

**1 件だけ削除する**: `DeleteMessage` には受信ハンドルが必要で、受信ハンドルは受信した時にしか手に入りません。そのため、サーバー側で受信 → `MessageId` が一致したものを削除、という流れにします。

```ts:src/sqs.ts
// TODO: ReceiveMessage で探して、MessageId が一致したら DeleteMessage
```

:::note alert
削除したメッセージは元に戻せません。画面では、削除と全件削除（`PurgeQueue`）の前に確認ダイアログを出します。
:::

### 6. テスト送信する

```ts:src/sqs.ts
// TODO: SendMessage（本文は JSON として正しいかをサーバー側で確認してから送る）
```

画面にはサンプルの本文（`{"orderId":"001","amount":1000}` など）をあらかじめ入れておくと、毎回入力しなくて済みます。

### 7. 画面とルーティングを作る

```ts:src/app.ts
// TODO: Hono のルーティング（上の API 一覧）と、静的 HTML の配信
```

```html:public/index.html
<!-- TODO: 件数の一覧、DLQ の中身のテーブル、戻す・削除ボタン、送信フォーム -->
```

### 8. 必要な IAM の権限

ローカル版では、SSO でログインした自分の権限で SQS を操作します。次の権限が必要です。

| 操作 | 必要なアクション |
| --- | --- |
| 件数の一覧 | `sqs:ListQueues`, `sqs:GetQueueAttributes` |
| DLQ の中身を見る | `sqs:ReceiveMessage` |
| 削除 | `sqs:DeleteMessage`, `sqs:PurgeQueue` |
| テスト送信 | `sqs:SendMessage` |
| DLQ から戻す | `sqs:StartMessageMoveTask`, `sqs:ListMessageMoveTasks`（DLQ 側の `ReceiveMessage` / `DeleteMessage` / `GetQueueAttributes` と、戻し先の `SendMessage` も必要） |

## 動作確認

### 1. 起動する

```bash
aws sso login --profile <プロファイル名>
export AWS_PROFILE=<プロファイル名>
export AWS_REGION=ap-northeast-1

npm run dev
```

ブラウザで `http://127.0.0.1:3000` を開きます。

### 2. 件数の一覧

<!-- TODO: スクリーンショット（アカウント ID やキューの URL は隠す） -->

### 3. DLQ の中身を見る

<!-- TODO: スクリーンショット。本文・受信回数・送信日時が並んでいること -->

### 4. テスト送信 → DLQ に移る → 画面で確認

壊れたメッセージ（`not-json`）をテスト送信し、約 9 分後に DLQ の件数が増えることを画面で確認します。

<!-- TODO: スクリーンショット -->

### 5. 画面から DLQ を戻す・削除する

<!-- TODO: スクリーンショット。戻した後、DLQ の件数が 0 になること -->

## 考察・ハマったポイント

「サクッと作れるだろう」と思っていましたが、実際にはいくつかつまずきました。

- ハマった点1: **見るだけのつもりが、受信回数が増えていた**
  - 原因: SQS には「見るだけ」の API がなく、`ReceiveMessage` は受信として数えられる
  - 対処: 中身を見られるのは DLQ だけにした。DLQ には `maxReceiveCount` を設定していないので、何回見ても別のキューに移ることはない
- ハマった点2: **同じメッセージが何度も表示された**
  - 原因: 可視性タイムアウトを短くしすぎると、受信中に同じメッセージがまた返ってくる
  - 対処: `VisibilityTimeout: 30` にし、`MessageId` で重複を取り除いた
- ハマった点3: **1 件だけ削除できない**
  - 原因: `DeleteMessage` には受信ハンドルが必要で、`MessageId` では削除できない
  - 対処: サーバー側で受信し直し、`MessageId` が一致したものを削除する
- ハマった点4: **VPN の中に置く構成まで手が回らなかった**
  - 原因: 社内向け ALB には、VPC・セキュリティグループ・DNS・証明書の準備が必要で、想像以上に作業が多かった
  - 対処: 今回はローカル版にとどめ、Hono のアプリ本体と入口を分けて、あとで Lambda に載せ替えられるようにした
- ハマった点5: <!-- TODO: 実装中に実際にハマったことを追記（SSO の期限切れなど） -->

## メリット・デメリット

| | 内容 |
| --- | --- |
| メリット | よく使う操作がボタン 1 つで済み、コマンドを覚えなくてよい |
| メリット | SSO の認証情報をそのまま使うので、認証の仕組みを作らなくてよい |
| メリット | `127.0.0.1` だけで待ち受けるので、外部に公開されない |
| デメリット | 自分の PC でしか使えず、チームでは共有できない（今回いちばん残念な点） |
| デメリット | 使う人それぞれに、AWS のアカウントと SQS の権限が必要なまま |
| デメリット | 中身を見るたびに受信回数が増えるという SQS の仕様は、画面にしても変わらない |
| デメリット | 削除などの操作が簡単になる分、誤操作には注意が必要 |

## まとめ

- DLQ の確認は、CLI よりも Web 画面のほうがずっと楽。ただし、作るのは思ったほど「サクッと」ではなかった
- 本当は VPN の中から開ける画面にしたかったが、時間が足りず、今回はローカルで動く画面にした
- SDK の 6 つの API で、件数・中身・削除・送信・戻すがそろう
- SQS には「見るだけ」の API がないので、中身を見るのは DLQ だけにする

次は、今回の Hono のアプリを Lambda に載せ、社内向け ALB の裏に置いて、VPN の中からチームで使えるようにしたいと考えています。

```text
（次回やりたい構成）
 社員の PC ─ VPN ─▶ 社内向け ALB（プライベートサブネット / SG で VPN の範囲だけ許可）
                         │
                         ▼
                    Lambda（同じ Hono のアプリ） ─▶ SQS
```

## 参考

- [AWS SDK for JavaScript v3 - SQS Client](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/sqs/)
- [Amazon SQS のデッドレターキュー](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html)
- [Amazon SQS の可視性タイムアウト](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html)
- [StartMessageMoveTask](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_StartMessageMoveTask.html)
- [Hono](https://hono.dev/)
- [Lambda 関数を Application Load Balancer のターゲットとして使用する](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/lambda-functions.html)（次回用）

---

## 公開前チェックリスト（公開時は削除）

- [ ] タイトルにキーワードが入っている
- [ ] タグを適切に設定した（最大5個）
- [ ] 環境・バージョンを明記した
- [ ] コードを実際に動かして確認した
- [ ] TODO コメントをすべて埋めた
- [ ] スクリーンショットのアカウント ID・キューの URL を隠した
- [ ] 機密情報（社名・顧客名・APIキー・社内URL・個人情報）が含まれていない
- [ ] 所属企業の情報公開ルール（副業・ブログ規定）に違反していない
- [ ] 参考リンクの引用元・ライセンスを確認した
- [ ] 誤字脱字・リンク切れを確認した
- [ ] `private: false` に変更して公開する
