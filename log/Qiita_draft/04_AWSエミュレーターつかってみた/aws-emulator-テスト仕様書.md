# AWS Emulator テスト仕様書

注文を処理する Lambda ハンドラー（[lambda/consumer/index.ts](../../../cdk-app/lambda/consumer/index.ts)）を、AWS Emulator の SQS と DynamoDB につないで確認するテストの仕様と結果です。環境の作り方は [aws-emulator-実装マニュアル.md](aws-emulator-実装マニュアル.md) を参照してください。

## 1. 実施記録

| 項目 | 2026-12-29 | （次回） |
| --- | --- | --- |
| 実施者 | Claude Code | |
| エミュレーター | 1.0.1425（2026.12.28、commit `247447d3`） | |
| OS / CPU | macOS 27.2.1 / arm64 | |
| Docker / Node.js | 28.3.2 / 24.21.0 | |
| AWS SDK（client-dynamodb、client-sqs） | 3.1151.0 | |
| 接続先アカウント | `000000000000` | |
| `npm run test:emulator` | 13 件成功、0 件失敗（4 回実行し、4 回とも同じ） | |
| `npm test`（既存） | 1 件成功、0 件失敗 | |
| 期待結果とエミュレーターの挙動の差異 | なし | |

既存の `npm test` の 1 件は、中身がコメントアウトされた雛形です。成功していますが、CDK の定義を検証しているわけではありません。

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

「失敗になる」は、そのメッセージの ID が `batchItemFailures` に入ることを指します。

### 3.1 ハンドラー + DynamoDB

SQS イベントは手で組み立て、ハンドラーに直接渡します。

| No | 入力 | 期待結果 | 結果 |
| --- | --- | --- | --- |
| C-01 | 新規の注文 | 成功になる。`pk` / `amount` / `messageId` / `createdAt` が保存される | OK |
| C-02 | 保存済みの注文と同じ `orderId` の、別メッセージ | 失敗になる。ログは `DUPLICATE_ORDER`。既存の `amount` は変わらない | OK |
| C-03 | 保存済みの注文と同じ `messageId`（再配信） | 成功になる。項目は `createdAt` も含めて変わらない | OK |
| C-04 | JSON でない本文 | 失敗になる。ログは `PROCESSING_ERROR` | OK |
| C-05 | `amount` なし | 同上。項目は保存されない | OK |
| C-06 | `amount` が文字列 | 同上。項目は保存されない | OK |
| C-07 | `orderId` が数値 | 同上。項目は保存されない | OK |
| C-08 | 本文が `null` | 失敗になる。ログは `PROCESSING_ERROR` | OK |
| C-09 | 正常 2 件、不正 1 件、重複 1 件の混在バッチ | 不正と重複の ID だけが返る。正常な 2 件は保存される | OK |
| C-10 | スロットリングの後に再処理（SDK の応答を 1 回だけ差し替える） | 1 回目は失敗になり、保存されない。ログは `PROCESSING_ERROR`。2 回目で保存される | OK |

### 3.2 SQS → ハンドラー → DynamoDB → DLQ

受信と成功分の削除は、テスト内の `poll()` で代用します。可視性タイムアウトは 1 秒（本番は 180 秒）、`maxReceiveCount` は `devConfig` の値（3）です。

| No | 入力 | 期待結果 | 結果 |
| --- | --- | --- | --- |
| P-01 | 正常 1 件 | 保存されてキューから消え、再配信されない。DLQ は 0 件 | OK |
| P-02 | 保存済みの注文と重複する 1 件 | ちょうど 3 回処理された後、元の本文のまま DLQ に移る。既存の `amount` は変わらない | OK |
| P-03 | 正常 1 件、不正 2 件 | 不正な 2 件だけが元の本文のまま DLQ に移る。正常な 1 件は 1 回だけ処理されて保存される | OK |

### 3.3 接続先の確認（guard.ts）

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

## 5. 失敗したときの切り分け

| 症状 | 疑う箇所 |
| --- | --- |
| 1 件も走らずに止まる | 接続先の設定か、エミュレーターの起動状態。表示された項目を確認する |
| 全件が失敗する | テーブルの作成に失敗している。`emulator.sh logs` を確認する |
| C-02、C-09、P-02 が失敗する | 条件付き書き込み（`ConditionExpression`） |
| C-03 だけが失敗する | 再配信の判定か、`ReturnValuesOnConditionCheckFailure` |
| C-04〜C-08 が失敗する | 本文の検証（`parseOrder`）か、`batchItemFailures` の返し方 |
| P-01〜P-03 だけが失敗する | キューの設定、`poll()`、マシンの負荷。負荷が原因なら再実行で結果が変わる |
| `NotImplemented`（HTTP 501）が出る | エミュレーターが未対応の操作 |

ハンドラーに問題がなく、エミュレーターの挙動が AWS の仕様と違う場合は、**期待結果を書き換えずに**、実施記録の「差異」に内容を残します。

## 6. 対象外

次の項目はこのテストでは確認していません。理由は [実装マニュアルの 7 章](aws-emulator-実装マニュアル.md#7-エミュレーターで確認できないこと) を参照してください。

- IAM の権限
- Lambda のイベントソースマッピングと、Lambda 上での実行
- CDK で作られるリソースと、エミュレーターへの CDK デプロイ
- 可視性タイムアウト 180 秒での動き
- 本物のスロットリング
- DLQ のアラーム、ログの保存、暗号化、TLS の強制
- Linux、Windows、Intel Mac での動作
