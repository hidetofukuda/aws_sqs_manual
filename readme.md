# AWS SQS マニュアル

Amazon SQS の使い方を、動くコードと手順書で学ぶためのリポジトリです。CDK で作る注文処理（SQS → Lambda → DynamoDB、失敗は DLQ）を題材に、ローカルでのテスト、管理画面、設計の記録（ADR）、Qiita 記事の下書きをまとめています。

## 目次

1. [ディレクトリ構成](#1-ディレクトリ構成)
2. [前提条件](#2-前提条件)
3. [CDK アプリ（cdk-app）](#3-cdk-アプリcdk-app)
4. [ローカルの結合テスト（test）](#4-ローカルの結合テストtest)
5. [SQS 管理画面（web-admin）](#5-sqs-管理画面web-admin)
6. [ドキュメント（log）](#6-ドキュメントlog)

## 1. ディレクトリ構成

```text
.
├── cdk-app/          CDK アプリ（キュー、DLQ、Lambda、DynamoDB、スケジュール）
│   ├── lib/          スタックとコンストラクト、ステージごとの設定
│   ├── lambda/       キューを読む Lambda（consumer）
│   ├── contracts/    イベント契約 order.created v1（JSON Schema）
│   └── test/         AWS につながないテスト
├── test/
│   ├── aws-emulator/ AWS Emulator を使う結合テスト
│   └── localstack/   LocalStack を使う結合テスト
├── web-admin/        SQS 管理画面（モック版と AWS 接続版）
└── log/              手順書、ADR、Qiita 記事の下書き、テンプレート
```

## 2. 前提条件

| 項目 | バージョン・条件 |
| --- | --- |
| Node.js | 20 以上（動作確認は 24） |
| AWS CDK | v2 |
| Docker | ローカルの結合テストを動かす場合 |
| AWS アカウント | デプロイする場合。CDK Bootstrap 済みであること |

## 3. CDK アプリ（cdk-app）

`dev` と `prd` の 2 つのステージを作ります。設定の違いは `cdk-app/lib/config.ts` にまとめています。アカウント ID は環境変数（`DEV_ACCOUNT_ID`、`PRD_ACCOUNT_ID`）から読むので、リポジトリには書きません。

```bash
cd cdk-app
npm ci
npm test                  # AWS につながないテスト
npx cdk diff 'dev/*'
npx cdk deploy 'dev/*'
```

構成とコマンドの一覧は [cdk-app/README.md](cdk-app/README.md) を参照してください。

## 4. ローカルの結合テスト（test）

同じテストケースを、2 種類のエミュレーターで動かせるようにしています。どちらも、接続先がローカルでなければテストを 1 件も走らせません（`guard.ts`）。

| | AWS Emulator | LocalStack |
| --- | --- | --- |
| 場所 | `test/aws-emulator/` | `test/localstack/` |
| 起動スクリプト | `emulator.sh` | `localstack.sh` |
| 接続先 | `https://127.0.0.1:9297` | `http://127.0.0.1:4566` |
| 必要なもの | Docker | Docker、`LOCALSTACK_AUTH_TOKEN` |
| 実行コマンド（cdk-app で） | `npm run test:emulator` | `npm run test:localstack` |

テストのコードはほぼ同じで、違うのは接続先、テスト用リソースの名前、`guard.ts` の確認内容です。テストケースと結果は [AWS Emulator テスト仕様書](log/Qiita_draft/04_AWSエミュレーターつかってみた/aws-emulator-テスト仕様書.md) に、採用の判断は [ADR-0002](log/ADR/adr-0002-ローカルの結合テストにAWS-Emulatorを採用する.md) にあります。

```bash
./test/aws-emulator/emulator.sh start
cd cdk-app
npm run test:emulator
cd ..
./test/aws-emulator/emulator.sh stop
```

## 5. SQS 管理画面（web-admin）

キューの件数や DLQ の中身をブラウザで確認する画面です。

```bash
cd web-admin
npm ci
npm run dev
```

| URL | 内容 |
| --- | --- |
| `http://127.0.0.1:3000/` | モック版。AWS にはつながず、ダミーデータを操作する |
| `http://127.0.0.1:3000/live.html` | AWS 接続版。画面で入力した接続設定は `live-config.local.json` に保存され、コミットされない |

## 6. ドキュメント（log）

### 手順書

| ファイル | 内容 |
| --- | --- |
| [aws-cdk-manual.md](log/aws-cdk-manual.md) | CDK v2 プロジェクトの作成手順 |
| [cdk-操作マニュアル.md](log/cdk-操作マニュアル.md) | デプロイ、削除などの操作 |
| [sqs-条件付き書き込み-dlq-手順.md](log/sqs-条件付き書き込み-dlq-手順.md) | 実際の AWS で条件付き書き込みと DLQ を確かめる手順 |
| [aws-organizations-アカウント作成手順.md](log/aws-organizations-アカウント作成手順.md) | Organizations で開発・本番アカウントを作る手順 |

### ADR（設計判断の記録）

| 番号 | 内容 |
| --- | --- |
| [ADR-0001](log/ADR/adr-0001-システム間連携の境界にSQSを採用する.md) | システム間連携の境界に Amazon SQS を採用する |
| [ADR-0002](log/ADR/adr-0002-ローカルの結合テストにAWS-Emulatorを採用する.md) | ローカルの結合テストに AWS Emulator を採用する |
| [ADR-0003](log/ADR/adr-0003-イベント契約をJSON-Schema-v1で定める.md) | イベント契約を JSON Schema v1 で定め、eventId を冪等キーにする |
| [CDK を利用した理由](log/ADR/ADR-CDKを利用した理由.md) | 書きかけ |

### Qiita 記事の下書き

`log/Qiita_draft/` に記事ごとのフォルダがあります。

| フォルダ | 記事 |
| --- | --- |
| 01 | クラウドを選ぶ 10 の理由と選ばない場合 |
| 02 | AWS マルチアカウント管理の進め |
| 03 | 会社のお金で AWS を使いたい |
| 04 | AWS エミュレーター使ってみた（実装マニュアル、テスト仕様書つき） |
| 05 | SQS の管理はコマンドより、Web でさくっと見れたほうが楽 |

### テンプレート

- [ADR テンプレート](log/adr-template.md)
- [Qiita 記事テンプレート](log/qiita-article-template.md)
