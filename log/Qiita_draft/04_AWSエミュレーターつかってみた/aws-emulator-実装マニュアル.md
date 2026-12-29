# AWS Emulator でのローカルテスト環境 実装マニュアル

SQS → Lambda → DynamoDB → DLQ の動きを、実際の AWS アカウントを使わずに手元で確認するための手順です。AWS 公式のローカルエミュレーター「AWS Emulator」を Docker で動かし、Jest のテストをそこに向けて実行します。

テストケースと実施結果は [aws-emulator-テスト仕様書.md](aws-emulator-テスト仕様書.md)、実 AWS での確認手順は [sqs-条件付き書き込み-dlq-手順.md](../../sqs-条件付き書き込み-dlq-手順.md) を参照してください。

## 0. 全体像

```text
 npm run test:emulator
        │
        ▼
 ┌────────────────┐ 環境変数を切り替えて実行 ┌──────────────────────────────┐
 │ emulator.sh run│ ───────────────────────▶ │ Jest                         │
 └────────────────┘                          │  1. guard.ts が接続先を確認  │
                                             │  2. テストがハンドラーを呼ぶ │
                                             └──────────────────────────────┘
                                                      │ https://127.0.0.1:9297
                                                      ▼
                                             ┌──────────────────────────────┐
                                             │ AWS Emulator（Docker）       │
                                             │  SQS / DLQ / DynamoDB        │
                                             └──────────────────────────────┘
```

ハンドラーは Lambda の中ではなく、**Jest のプロセス内で直接呼び出します**。SQS からの受信と、成功したメッセージの削除は、テスト内の `poll()` が Lambda のイベントソースマッピングの代わりに行います。

| 場所 | 内容 |
| --- | --- |
| [Dockerfile](../../../test/aws-emulator/Dockerfile) | 公式の手順どおりのイメージ定義 |
| [emulator.sh](../../../test/aws-emulator/emulator.sh) | `build` / `start` / `status` / `logs` / `stop` / `run` |
| [jest.config.js](../../../test/aws-emulator/jest.config.js)、[tsconfig.json](../../../test/aws-emulator/tsconfig.json) | `cdk-app/node_modules` を使うための設定 |
| [test/guard.ts](../../../test/aws-emulator/test/guard.ts) | 接続先がローカルでなければ、テストを 1 件も走らせずに止める |
| [test/helpers.ts](../../../test/aws-emulator/test/helpers.ts) | テーブルとキューの作成、`poll()` などの共通処理 |
| [test/consumer.emulator.test.ts](../../../test/aws-emulator/test/consumer.emulator.test.ts) | ハンドラー + DynamoDB（C-01〜C-10） |
| [test/pipeline.emulator.test.ts](../../../test/aws-emulator/test/pipeline.emulator.test.ts) | SQS から DLQ まで（P-01〜P-03） |

## 1. 事前準備

| 必要なもの | 動作確認したバージョン |
| --- | --- |
| macOS（Apple シリコン） | 27.2.1 |
| Docker Desktop（起動しておく） | Docker 28.3.2 |
| Node.js | 24.21.0 |
| AWS CLI v2（接続先の確認に使う） | 2.37.9 |

AWS アカウントやログインは不要です。依存パッケージを入れ、イメージを作ります。

```bash
cd cdk-app
npm ci
cd ..
./test/aws-emulator/emulator.sh build
```

最後にエミュレーターのバージョンが表示されれば完了です。

```text
Version: 1.0.1425
Release date: 2026.12.28
Commit: 247447d3088ce93a7fe58e1c97d9cf429f22a0b6
```

> **注意**: Dockerfile は常に最新の LTS 版を取得するので、`build` した日によってバージョンが変わります。テスト結果には、このバージョンも記録してください。

## 2. 起動と接続先の確認

以降のコマンドは、特に断りがなければリポジトリのルートで実行します。

```bash
./test/aws-emulator/emulator.sh start
./test/aws-emulator/emulator.sh status
```

`start` は、ヘルスチェック（`GET /__admin/health`）が `ok` を返すまで待ちます。接続先を確認します。

```bash
./test/aws-emulator/emulator.sh run aws sts get-caller-identity
```

**期待結果**: `Account` が `000000000000`。それ以外なら、ここで止めます。

### `run` がしていること

`run` は、指定したコマンドの間だけ環境変数を切り替えます。実行した端末には何も残りません。

| 操作 | 環境変数 | 理由 |
| --- | --- | --- |
| 設定 | `AWS_ENDPOINT_URL` | 接続先を `https://127.0.0.1:9297` にする |
| 設定 | `AWS_SHARED_CREDENTIALS_FILE`、`AWS_CONFIG_FILE` | `~/.aws/credentials` と `~/.aws/config` を使わせない |
| 設定 | `AWS_CA_BUNDLE`、`NODE_EXTRA_CA_CERTS` | 自己署名証明書を信頼させる。Node.js には後者が必要 |
| 設定 | `AWS_EC2_METADATA_DISABLED`、`AWS_DISABLE_HOST_PREFIX_INJECTION` | メタデータの参照と、ホスト名への接頭辞の付加を止める |
| 設定 | `AWS_REGION`、`AWS_DEFAULT_REGION` | `us-east-1` に統一する |
| 解除 | `AWS_ACCESS_KEY_ID`、`AWS_PROFILE` など | 実 AWS の認証情報を使わせない |
| 解除 | `AWS_ENDPOINT_URL_*` | サービス別の指定は `AWS_ENDPOINT_URL` より優先されるため |

> **注意**: `run` を付け忘れた `aws` コマンドは、**実際の AWS に向かいます**。

### 起動オプションのポイント

| 箇所 | 何をしているか |
| --- | --- |
| `-p 127.0.0.1:9297:9297` | 自分のマシンからだけ接続できるようにする。`127.0.0.1:` を省くとネットワークに公開される |
| `-e EMULATOR_TELEMETRY=off` | 既定でオンになっている利用データの送信を止める |
| `-v "$HOME/.aws/emulator:..."` | 起動時に作られる認証情報と証明書を、ホスト側から読めるようにする |

起動ログに「`0.0.0.0` で待ち受けているため他のマシンから届く」という警告が出ます。これはコンテナ内の話で、ホスト側は上の `-p` の指定で `127.0.0.1` に限定されています。

## 3. テストへの組み込み

### 3.1 cdk-app の変更

[package.json](../../../cdk-app/package.json) の変更は次の 2 行だけです。

```diff
   "scripts": {
+    "test:emulator": "../test/aws-emulator/emulator.sh run jest --config ../test/aws-emulator/jest.config.js --runInBand"
   },
   "devDependencies": {
+    "@aws-sdk/client-sqs": "^3.1151.0",
```

`client-sqs` は、すでに入っていた `client-dynamodb` と同じバージョンに揃えています。既存の `npm test` は `cdk-app/test` だけを対象にしているので、影響を受けません。

### 3.2 実行

```bash
cd cdk-app
npm run test:emulator
```

**期待結果**: 13 件すべて成功する（約 20 秒）。

```text
Test Suites: 2 passed, 2 total
Tests:       13 passed, 13 total
```

`run` を通さずに Jest を直接実行すると、`guard.ts` が止めます。

```bash
npx jest --config ../test/aws-emulator/jest.config.js
```

```text
接続先がローカルのエミュレーターではないため中止しました。emulator.sh run を通して実行してください。
- AWS_ENDPOINT_URL が https://127.0.0.1:9297 ではない
...
```

### 3.3 実装のポイント

| 箇所 | 理由 |
| --- | --- |
| `guard.ts` を Jest の `globalSetup` に置く | ここで例外を投げると、テストは 1 件も実行されない |
| `TABLE_NAME` を設定してからハンドラーを `require` する | ハンドラーは読み込み時に `TABLE_NAME` を確定する。`import` は先に実行されるので間に合わない |
| `SQSClient` に `useQueueUrlAsEndpoint: false` を付ける | 既定では、キュー URL のホストに接続先が切り替わる |
| `@swc/jest` に `jsc.parser.syntax: 'typescript'` を書く | 明示しないと TypeScript として解析されない |
| 可視性タイムアウトを 1 秒にする（本番は 180 秒） | 再配信を待つ時間を縮めるため。DLQ に移るまで 10 分弱かかるところが数秒で済む |
| `maxReceiveCount` を `devConfig` から読む | 設定とテストのずれを防ぐ |
| 名前にランダムな値を付け、キューはテストごとに作り直す | エミュレーターにはリセット用の API がないため |

## 4. （任意）CDK でエミュレーターにデプロイする

> **未検証**: 下の差分で `cdk synth 'emu/*'` が通ることは確認済みですが、**エミュレーターへの bootstrap とデプロイは試していません**。差分はリポジトリにも適用していません。

`devConfig` は実アカウントの ID に固定されているので、エミュレーター用の設定を追加します。

対象: [lib/config.ts](../../../cdk-app/lib/config.ts)

```diff
 export interface EnvConfig {
-  stageName: 'dev' | 'prd';
+  stageName: 'dev' | 'prd' | 'emu';
   account: string;
```

`devConfig` の後に追加します。

```ts
// AWS Emulator 用。アカウント ID は 000000000000 固定
export const emuConfig: EnvConfig = {
  ...devConfig,
  stageName: 'emu',
  account: '000000000000',
  region: 'us-east-1',
};
```

対象: [lib/app.ts](../../../cdk-app/lib/app.ts)

```diff
-import { devConfig, prdConfig } from '../lib/config';
+import { devConfig, emuConfig, prdConfig } from '../lib/config';

 const app = new App();

-for (const config of [devConfig, prdConfig]) {
+// 接続先がエミュレーターなら emu だけ、そうでなければ dev と prd だけを対象にする
+const configs = process.env.AWS_ENDPOINT_URL ? [emuConfig] : [devConfig, prdConfig];
+
+for (const config of configs) {
```

`run` を通すと `emu` だけ、通さないと `dev` と `prd` だけが対象になります。

```bash
cd cdk-app
../test/aws-emulator/emulator.sh run npx cdk ls            # emu/App だけが出ることを確認
../test/aws-emulator/emulator.sh run npx cdk synth 'emu/*'

# ここから先は未検証
../test/aws-emulator/emulator.sh run npx cdk bootstrap aws://000000000000/us-east-1
../test/aws-emulator/emulator.sh run npx cdk deploy 'emu/*'
```

> **注意**: デプロイの前に、必ず `run aws sts get-caller-identity` で `000000000000` を確認します。

Lambda で `object is not extensible` というエラーが出た場合、Lambda の環境変数に `AWS_LAMBDA_NODEJS_NO_GLOBAL_AWSLAMBDA=true` を設定して解消した事例があります（参考資料の builder.aws.com の記事。この環境では未確認）。

## 5. 後片付け

```bash
./test/aws-emulator/emulator.sh stop
```

キューやテーブルはメモリ上だけにあるので、停止するとすべて消えます。`~/.aws/emulator/9297/` の認証情報と証明書も、停止時に削除されることを確認しています。

イメージ（約 1.7 GB）も不要なら削除します。

```bash
docker rmi aws-emulator
```

## 6. トラブルシューティング

| 症状 | 確認ポイント |
| --- | --- |
| `Docker に接続できません` | Docker Desktop が起動しているか |
| `イメージがありません` | `emulator.sh build` を実行したか |
| `エミュレーターが応答しません` | `emulator.sh start` を実行したか。起動済みなら `emulator.sh logs` を見る |
| `接続先がローカルのエミュレーターではないため中止しました` | `npm run test:emulator` か `emulator.sh run` を通しているか |
| `self signed certificate` などの証明書エラー | `run` を通しているか。証明書は起動のたびに変わるので、コピーした `ca.pem` は使わない |
| 認証エラーになる | エミュレーターを再起動していないか。認証情報も起動ごとに作り直されるので、`run` からやり直す |
| HTTP 501 `NotImplemented` | エミュレーターが未対応の操作。実 AWS で確認する |
| 前回作ったキューやテーブルが無い | 停止すると消える仕様 |
| P-02、P-03 だけがまれに失敗する | マシンの負荷が高くないか。可視性タイムアウトが 1 秒と短いので、処理が遅れると再配信が早まる |

## 7. エミュレーターで確認できないこと

エミュレーターのテストが通っても、次の項目は実 AWS の dev 環境で確認が必要です。

| 項目 | 理由 |
| --- | --- |
| IAM の権限（`grantWriteData` など） | IAM ポリシーは AWS と同じようには評価されない |
| Lambda のイベントソースマッピング | テストでは `poll()` で代用している。`batchSize`、`reportBatchItemFailures`、`maxConcurrency` の設定は通らない |
| Lambda の実行環境 | ハンドラーを Jest 内で直接呼んでいるため、タイムアウト、メモリ、バンドル結果は確認できない |
| CDK で作られるリソース | テスト用のテーブルとキューは `helpers.ts` が作る。`cdk-app/lib` の定義そのものは使わない |
| 可視性タイムアウト 180 秒での動き | テストでは 1 秒にしている |
| 本物のスロットリング | C-10 は SDK の応答を差し替えている |
| DLQ のアラーム、ログの保存、暗号化、TLS の強制 | テストの対象に含めていない |
| 性能と料金 | ローカルの 1 コンテナで動くため、参考にならない |

## 参考資料

- [AWS Emulator ユーザーガイド（PDF）](https://docs.aws.amazon.com/pdfs/emulator/latest/userguide/emulator-ug.pdf)
- [AWS SDK と CLI をエミュレーターに向ける](https://docs.aws.amazon.com/emulator/latest/userguide/point-sdk-to-emulator.html)
- [AWS Emulator とは](https://docs.aws.amazon.com/emulator/latest/userguide/what-is-service.html)
- [A real workload on the AWS Emulator（builder.aws.com、コミュニティ記事）](https://builder.aws.com/content/3KdcFfKHMbjDQBTUeP12qmtsLfs/a-real-workload-on-the-aws-emulator)
