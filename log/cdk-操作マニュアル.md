# AWS CDK v2 操作マニュアル

`cdk-app` ディレクトリの CDK アプリを、AWS へデプロイ・確認・削除するときのコマンド手順です。プロジェクトの作成手順は [aws-cdk-manual.md](aws-cdk-manual.md) を参照してください。

- 実行場所は、すべて `cdk-app` ディレクトリです。
- `<ACCOUNT_ID>` は自分の AWS アカウント ID に、リージョンは環境に合わせて置き換えてください。
- このアプリには `dev/App` と `prd/App` の 2 スタックがあります。誤って本番に触れないよう、スタック名は毎回指定してください。

## 1. 前提条件

- Node.js の LTS 版と npm
- AWS CLI v2
- AWS アカウントと、デプロイ対象のリソースを作成できる権限
- AWS CLI で利用できる認証情報とデプロイ先リージョン

認証情報が有効か確認します。

```bash
aws sts get-caller-identity
```

CDK CLI はプロジェクトにインストールされているものを `npx cdk` で使います。

```bash
cd cdk-app
npx cdk --version
```

## 2. 作成（デプロイ）

### 2.1 bootstrap（アカウント・リージョンごとに初回だけ）

CDK がデプロイに使う S3 バケットや IAM ロールを含む `CDKToolkit` スタックを作ります。

```bash
npx cdk bootstrap aws://<ACCOUNT_ID>/ap-northeast-1
```

### 2.2 デプロイ

デプロイ先のアカウント ID は、リポジトリに書かず環境変数で渡します（[config.ts](../cdk-app/lib/config.ts)）。

| 環境変数 | 対象 |
| --- | --- |
| `DEV_ACCOUNT_ID` | `dev/*` |
| `PRD_ACCOUNT_ID` | `prd/*` |

```bash
export DEV_ACCOUNT_ID=<dev のアカウント ID>
npx cdk deploy 'dev/*'
```

設定しないと、ダミーの ID（dev は `111111111111`）になります。この場合も synth とテストはできますが、デプロイしようとすると、CDK が「認証情報のアカウントと違う」として止めます。間違ったアカウントに誤ってデプロイしてしまうことはありません。

| オプション | 用途 |
| --- | --- |
| `--require-approval never` | IAM やセキュリティグループの変更があっても確認せずに進める（CI 向け） |
| `--profile <名前>` | 使う AWS プロファイルを指定する |
| `--hotswap` | Lambda のコードなどを CloudFormation を通さず直接更新する（開発環境専用） |
| `--outputs-file outputs.json` | スタックの出力値をファイルに保存する |

## 3. 破棄（削除）

```bash
npx cdk destroy 'dev/*'
```

- 確認なしで削除する場合は `--force` を付けます。
- `RemovalPolicy.RETAIN` のリソース（このアプリでは prd の DynamoDB テーブルとロググループ）は、スタックを削除しても残ります。不要ならコンソールから手動で削除します。
- `CDKToolkit` スタックは `cdk destroy` では消えません。完全に片付ける場合は、S3 バケットを空にしてから CloudFormation で `CDKToolkit` を削除します。

## 4. その他の主要コマンド

### よく使うコマンド

| コマンド | 内容 | 例 |
| --- | --- | --- |
| `cdk list`（`cdk ls`） | アプリ内のスタック名を一覧表示する | `npx cdk ls` |
| `cdk synth` | CloudFormation テンプレートを生成して表示する。`cdk.out/` に出力される | `npx cdk synth 'dev/*'` |
| `cdk diff` | デプロイ済みのスタックと手元のコードの差分を表示する | `npx cdk diff 'dev/*'` |
| `cdk watch` | ファイルの変更を監視し、自動でデプロイする（既定で hotswap を使う。開発環境専用） | `npx cdk watch 'dev/*'` |
| `cdk doctor` | CDK の環境（バージョン、環境変数など）を診断する | `npx cdk doctor` |

日常的な流れは次のとおりです。

```bash
npx cdk ls             # スタック名を確認
npx cdk synth 'dev/*'  # テンプレートが生成できるか確認（cdk-nag のチェックもここで走る）
npx cdk diff 'dev/*'   # 何が変わるか確認
npx cdk deploy 'dev/*' # 反映
```

### 状況に応じて使うコマンド

| コマンド | 内容 |
| --- | --- |
| `cdk init` | 新しい CDK プロジェクトを作成する（例: `cdk init app --language typescript`） |
| `cdk context` | `cdk.context.json` にキャッシュされた値を表示・削除する。`--clear` で全削除 |
| `cdk import` | コンソールなどで作成済みの既存リソースを、スタックの管理下に取り込む |
| `cdk drift` | コンソールでの手動変更など、実リソースとスタック定義のずれを検出する |
| `cdk rollback` | 更新に失敗して止まったスタックを、直前の安定した状態に戻す |
| `cdk gc` | bootstrap 用の S3 バケットや ECR に溜まった不要なアセットを削除する |
| `cdk notices` | CDK に関するセキュリティ情報などのお知らせを表示する |
| `cdk docs` | ブラウザで CDK API リファレンスを開く |

## 5. トラブル時の確認ポイント

- **認証エラー**: `aws sts get-caller-identity` で、想定したアカウントにログインしているか確認します。
- **`This stack uses assets, so the toolkit stack must be deployed`**: 対象のアカウント・リージョンで bootstrap が済んでいません。2.1 を実行します。
- **デプロイが途中で失敗した**: CloudFormation コンソールのスタックの「イベント」タブで原因を確認し、必要なら `cdk rollback` を実行します。
- **synth で cdk-nag のエラーが出る**: 指摘を修正するか、理由を書いて `acknowledge` で抑制します。

## 参考資料

- [AWS CDK CLI リファレンス（コマンド一覧）](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd.html)
- [AWS CDK CLI の概要](https://docs.aws.amazon.com/cdk/v2/guide/cli.html)
- [cdk bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-bootstrap.html) / [Bootstrapping の解説](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html)
- [cdk deploy](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-deploy.html)
- [cdk destroy](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-destroy.html)
- [cdk list](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-list.html)
- [cdk synth](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-synth.html)
- [cdk diff](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-diff.html)
- [cdk watch](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-watch.html)
- [cdk doctor](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-doctor.html)
- [cdk init](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-init.html)
- [cdk context](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-context.html)
- [cdk import](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-import.html)
- [cdk drift](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-drift.html)
- [cdk rollback](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-rollback.html)
- [cdk gc](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-gc.html)
- [cdk notices](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-notices.html)
- [AWS CDK CLI のソースコード（GitHub）](https://github.com/aws/aws-cdk-cli)
