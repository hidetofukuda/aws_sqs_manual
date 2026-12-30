# AWS Emulator テスト仕様書

注文を処理する Lambda ハンドラー（[lambda/consumer/index.ts](../../../cdk-app/lambda/consumer/index.ts)）を、AWS Emulator の SQS、DynamoDB、EventBridge Scheduler につないで確認するテストの仕様と結果です。メッセージの本文は、イベント契約 order.created v1（[ADR-0003](../../ADR/adr-0003-イベント契約をJSON-Schema-v1で定める.md)）に従います。環境の作り方は [aws-emulator-実装マニュアル.md](aws-emulator-実装マニュアル.md) を参照してください。

## 1. 実施記録

| 項目 | 2026-12-29 | 2026-12-29（契約 v1 の導入後） |
| --- | --- | --- |
| 実施者 | Claude Code | Claude Code |
| エミュレーター | 1.0.1425（2026.12.28、commit `247447d3`） | 同左 |
| OS / CPU | macOS 27.2.1 / arm64 | 同左 |
| Docker / Node.js | 28.3.2 / 24.21.0 | 同左 |
| AWS SDK（client-dynamodb、client-sqs） | 3.1151.0 | 同左（client-scheduler、client-iam は 3.1198.0） |
| 接続先アカウント | `000000000000` | 同左 |
| `npm run test:emulator` | 13 件成功、0 件失敗（4 回実行し、4 回とも同じ） | 17 件成功、0 件失敗（約 80 秒。うち約 60 秒は E-01 のスケジュール待ち） |
| `npm test` | 1 件成功、0 件失敗 | 18 件成功、0 件失敗（契約 13 件、スケジュールの定義 5 件） |
| 期待結果とエミュレーターの挙動の差異 | なし | なし |

初回の `npm test` の 1 件は、中身がコメントアウトされた雛形でした。契約 v1 の導入時に雛形を削除し、契約の検証（`test/contract.test.ts`）と、スケジュールの定義の検証（`test/order-schedule.test.ts`）に置き換えました。どちらもエミュレーターを使いません。

## 2. 実行方法

```bash
./test/aws-emulator/emulator.sh start
./test/aws-emulator/emulator.sh run aws sts get-caller-identity   # Account が 000000000000
cd cdk-app
npm run test:emulator

# 1 件だけ実行する場合
npm run test:emulator -- -t 'P-02'
```

## 3. テストケース

「失敗になる」は、そのメッセージの ID が `batchItemFailures` に入ることを指します。入力の「注文」は、特に書いていなければ order.created v1 の本文で、`eventId` は毎回新しい値です。

### 3.1 ハンドラー + DynamoDB

SQS イベントは手で組み立て、ハンドラーに直接渡します。

| No | 入力 | 期待結果 | 結果 |
| --- | --- | --- | --- |
| C-01 | 新規の注文 | 成功になる。`pk` / `amount` / `eventId` / `correlationId` / `source` / `occurredAt` / `messageId` / `createdAt` が保存される | OK |
| C-02 | 保存済みの注文と同じ `orderId` で、`eventId` が違う注文 | 失敗になる。ログは `DUPLICATE_ORDER`。既存の `amount` は変わらない | OK |
| C-03 | 保存済みの注文と同じメッセージ（SQS の再配信） | 成功になる。ログは `already processed`。項目は `createdAt` も含めて変わらない | OK |
| C-11 | 保存済みの注文と同じ本文を、別の `messageId` で送り直す（Scheduler の再試行や Producer の送り直し） | 成功になる。ログは `already processed`。項目は変わらない | OK |
| C-04 | JSON でない本文 | 失敗になる。ログは `CONTRACT_VIOLATION` で、`violations` に違反の内容が入る | OK |
| C-05 | `data.amount` なし | 同上。項目は保存されない | OK |
| C-06 | `data.amount` が文字列 | 同上。項目は保存されない | OK |
| C-07 | `data.orderId` が数値 | 同上。項目は保存されない | OK |
| C-08 | 本文が `null` | 同上 | OK |
| C-12 | 旧形式（封筒なしの `{orderId, amount}`） | 同上。項目は保存されない | OK |
| C-13 | `schemaVersion` が `"2"` | 同上。項目は保存されない | OK |
| C-09 | 正常 2 件、JSON でない 1 件、重複 1 件の混在バッチ | 違反と重複の ID だけが返る。正常な 2 件は保存される | OK |
| C-10 | スロットリングの後に再処理（SDK の応答を 1 回だけ差し替える） | 1 回目は失敗になり、保存されない。ログは `PROCESSING_ERROR`。2 回目で保存される | OK |

### 3.2 SQS → ハンドラー → DynamoDB → DLQ

受信と成功分の削除は、テスト内の `poll()` で代用します。可視性タイムアウトは 1 秒（本番は 180 秒）、`maxReceiveCount` は `devConfig` の値（3）です。

| No | 入力 | 期待結果 | 結果 |
| --- | --- | --- | --- |
| P-01 | 正常 1 件 | 保存されてキューから消え、再配信されない。DLQ は 0 件 | OK |
| P-02 | 保存済みの注文と重複する 1 件 | ちょうど 3 回処理された後、元の本文のまま DLQ に移る。既存の `amount` は変わらない | OK |
| P-03 | 正常 1 件、契約違反 2 件（JSON でない、旧形式） | 違反の 2 件だけが元の本文のまま DLQ に移る。正常な 1 件は 1 回だけ処理されて保存される | OK |

### 3.3 Scheduler → SQS → ハンドラー → DynamoDB

エミュレーターに 1 回だけ動くスケジュール（`at()`）を作ります。Input には、CDK のスタックと同じ雛形（`orderCreatedV1Template`）を使います。`at()` は分単位なので、次の分になるまで最大で約 65 秒待ちます。

| No | 入力 | 期待結果 | 結果 |
| --- | --- | --- | --- |
| E-01 | スケジュールが送った注文と、同じ本文を別メッセージとして送り直したもの | 本文の `<aws.scheduler.*>` が置き換わり、`eventId` と `orderId` が `<スケジュール名>:<予定時刻>` になる。注文が保存される。送り直しは `already processed` で成功し、項目は変わらない。本体キューと DLQ は 0 件 | OK |

エミュレーターは、スケジュールのロールの権限を評価しました。ロールに `sqs:SendMessage` がないと、メッセージは届かず、ログに `AccessDenied` が出ます。

### 3.4 接続先の確認（guard.ts）

どの場合も、テストが 1 件も走らずに止まることを確認します。

| 条件 | 結果 |
| --- | --- |
| `emulator.sh run` を通さずに Jest を実行する | OK |
| `AWS_ENDPOINT_URL` がローカル以外を指している | OK |
| サービス別の接続先（`AWS_ENDPOINT_URL_SQS`）が設定されている | OK |
| `AWS_PROFILE` が設定されている | OK |

エミュレーターの停止中に `emulator.sh run` を実行すると、コマンドを実行せずエラーで止まることも確認しました。

## 4. テストが不具合を検出できることの確認

ハンドラーをわざと壊し、対応するテストが落ちることを確認しました。確認後は元に戻し、差分がないことと、13 件すべてが成功することを確認しています。

| 壊した箇所 | 落ちたテスト | 件数 |
| --- | --- | --- |
| 条件式 `attribute_not_exists(pk)` を削除 | C-02、C-03、C-09、P-02 | 4 |
| 再配信の判定（`messageId` の比較）を無効化 | C-03 | 1 |
| `batchItemFailures` への追加を削除 | C-02、C-04〜C-10、P-02、P-03 | 10 |
| 冪等性の判定を、`eventId` ではなく `messageId` の比較に戻す（契約 v1 の導入後に実施） | C-11 | 1 |

上の 3 行は契約 v1 を導入する前の 13 件で確かめた結果です。

## 5. 失敗したときの切り分け

| 症状 | 疑う箇所 |
| --- | --- |
| 1 件も走らずに止まる | 接続先の設定か、エミュレーターの起動状態。表示された項目を確認する |
| 全件が失敗する | テーブルの作成に失敗している。`emulator.sh logs` を確認する |
| C-02、C-09、P-02 が失敗する | 条件付き書き込み（`ConditionExpression`） |
| C-03、C-11 が失敗する | 冪等性の判定（`eventId` の比較）か、`ReturnValuesOnConditionCheckFailure` |
| C-04〜C-08、C-12、C-13 が失敗する | 契約の検証（`contracts/index.ts` とスキーマ）か、`batchItemFailures` の返し方 |
| E-01 だけが失敗する | スケジュールの作成、ロールの権限（`emulator.sh logs` で `AccessDenied` を探す）、Input の雛形 |
| P-01〜P-03 だけが失敗する | キューの設定、`poll()`、マシンの負荷。負荷が原因なら再実行で結果が変わる |
| `NotImplemented`（HTTP 501）が出る | エミュレーターが未対応の操作 |

ハンドラーに問題がなく、エミュレーターの挙動が AWS の仕様と違う場合は、**期待結果を書き換えずに**、実施記録の「差異」に内容を残します。

## 6. 対象外

次の項目はこのテストでは確認していません。理由は [実装マニュアルの 7 章](aws-emulator-実装マニュアル.md#7-エミュレーターで確認できないこと) を参照してください。

- IAM の権限（E-01 でロールの権限は評価されたが、AWS と同じ評価かは確認していない）
- 実際の AWS の Scheduler で、文字列の途中に書いた `<aws.scheduler.scheduled-time>` も置き換わること（エミュレーターでは置き換わった）
- Lambda のイベントソースマッピングと、Lambda 上での実行
- CDK で作られるリソースと、エミュレーターへの CDK デプロイ
- 可視性タイムアウト 180 秒での動き
- 本物のスロットリング
- DLQ のアラーム、ログの保存、暗号化、TLS の強制
- Linux、Windows、Intel Mac での動作
