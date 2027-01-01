# cdk-app

SQS → Lambda → DynamoDB の注文処理と、失敗したメッセージを受け取る DLQ を作る CDK アプリです（TypeScript）。

## 構成

| パス | 内容 |
| --- | --- |
| `lib/app.ts` | エントリーポイント。`cdk.json` の `app` から呼ばれ、`dev` と `prd` のステージを作る |
| `lib/config.ts` | ステージごとの設定（アカウント、リージョン、メモリ、`maxReceiveCount` など） |
| `lib/app-stage.ts` | ステージ。cdk-nag（AwsSolutionsChecks）をかける |
| `lib/app-stack.ts` | スタック本体。DynamoDB テーブル、ingest キューと DLQ、Lambda、スケジュールを作る |
| `lib/constructs/queue-with-dlq.ts` | キュー、DLQ、DLQ のアラームをまとめたコンストラクト |
| `lib/constructs/order-schedule.ts` | EventBridge Scheduler で注文イベントを定期的に送るコンストラクト |
| `lambda/consumer/index.ts` | キューを読む Lambda。契約を検証し、DynamoDB に条件付きで書き込む |
| `contracts/` | イベント契約 order.created v1 の JSON Schema と検証処理（[ADR-0003](../log/ADR/adr-0003-イベント契約をJSON-Schema-v1で定める.md)） |
| `test/` | AWS につながないテスト（契約の検証、スケジュールの定義） |

## デプロイ先のアカウント

公開リポジトリに実際の ID を書かないため、アカウント ID は環境変数から読みます。

```bash
export DEV_ACCOUNT_ID=<dev のアカウント ID>
export PRD_ACCOUNT_ID=<prd のアカウント ID>
```

未設定のときはダミーの ID になります。`synth` とテストはできますが、デプロイは止まります。

## よく使うコマンド

```bash
npm ci                     # 依存パッケージのインストール
npm run build              # 型チェック
npm test                   # AWS につながないテスト
npm run test:emulator      # AWS Emulator を使う結合テスト（../test/aws-emulator）
npm run test:localstack    # LocalStack を使う結合テスト（../test/localstack）

npx cdk synth 'dev/*'      # テンプレートを出力する
npx cdk diff 'dev/*'       # デプロイ済みとの差分を見る
npx cdk deploy 'dev/*'     # dev にデプロイする
npx cdk destroy 'dev/*'    # dev を削除する
```

詳しい手順は [CDK 操作マニュアル](../log/cdk-操作マニュアル.md) を参照してください。
