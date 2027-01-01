# ADR-0002: ローカルの結合テストに AWS Emulator を採用する

| 項目 | 内容 |
| --- | --- |
| ステータス | Proposed |
| 決定日 | 未定（承認時に記入） |
| 起票日 | 2026-12-29 |
| 起票者 | （要記入） |
| 意思決定者 | （要記入） |
| 関係者 | （要記入） |
| 関連ADR | [ADR-0001: システム間連携の境界にAmazon SQSを採用する](adr-0001-システム間連携の境界にSQSを採用する.md) |
| 関連チケット/資料 | [実装マニュアル](../Qiita_draft/04_AWSエミュレーターつかってみた/aws-emulator-実装マニュアル.md)、[テスト仕様書](../Qiita_draft/04_AWSエミュレーターつかってみた/aws-emulator-テスト仕様書.md) |

## 1. コンテキスト（背景・課題）

- 背景:
  - 注文処理を SQS → Lambda → DynamoDB で構成し、失敗したメッセージは DLQ に移している。
  - 重複注文の防止と再配信の判定は、DynamoDB の条件付き書き込みで実現している。
- 課題:
  - この動きを確かめるには、dev 環境（実際の AWS）へのデプロイが必要だった。
  - 可視性タイムアウトが 180 秒なので、DLQ に移るまで 1 回の確認に 10 分弱かかる。
  - 手順が手作業のため、ハンドラーを変更するたびに同じ確認を繰り返すのが難しい。
  - 既存の `npm test` は雛形だけで、ハンドラーの動作を検証していない。
- 前提・制約:
  - 開発機は macOS（Apple シリコン）で、Docker を使える。
  - ハンドラーは TypeScript、テストは Jest で書く。
  - テストから誤って実際の AWS に接続してはならない。

## 2. 決定ドライバー（判断基準）

重要度の高い順に並べる。

1. 安全性: 実際の AWS に誤って接続しないこと
2. 再現性: 条件付き書き込みと DLQ への移動を、AWS と同じ結果で確認できること
3. 速さ: コードを変えるたびに実行できること
4. コストと利用条件: 料金、アカウント登録、商用利用の制限が少ないこと
5. 保守性: 今後も更新が続くと見込めること

## 3. 検討した選択肢

### 選択肢A: AWS Emulator

- 概要: AWS 公式のローカルエミュレーター。2026-11-11 に一般公開された。
- メリット:
  - 追加のサービス料がかからず、AWS アカウントも不要
  - AWS が提供しており、AWS SDK と AWS CLI を環境変数だけで接続できる
  - このリポジトリの 13 件のテストが、期待値を変えずにすべて成功した
- デメリット:
  - 公開から日が浅く、利用実績が少ない
  - macOS では Docker イメージを自分で作る必要がある（約 1.7 GB）
  - IAM ポリシーは AWS と同じようには評価されず、AWS との一致度はサービスごとに異なる
  - リセット用の API がない。テストごとに別名のテーブルやキューを作るか、再起動して空にする

### 選択肢B: LocalStack

- 概要: 以前から使われている、サードパーティー製の AWS エミュレーター。
- メリット:
  - 利用実績と情報が多い
  - 有料プランでは、対応するサービスと機能が増える
- デメリット:
  - 2026-03-23 に Community 版のサポートが終わり、現在のイメージにはアカウントと認証トークンが必要
  - 無料の Hobby プランは商用利用が禁止されている。業務で使うには有料プラン（月額 39 ドルから）が必要
- 備考: 起票時点では試していない。2026-12-30 に、同じテストケースを LocalStack で動かす版（`test/localstack`）を追加した。実行結果はまだ記録していない。

### 選択肢C: Moto（サーバーモード）

- 概要: オープンソースの AWS モックライブラリ。サーバーとして起動すると、Python 以外の SDK からも使える。
- メリット:
  - Apache License 2.0 で、アカウント登録が不要
  - リセット用の API があり、起動したまま全データを消せる
  - SQS の DLQ の設定（`maxReceiveCount`）に対応している（選択肢 A も同じ）
- デメリット:
  - AWS の公式ツールではなく、挙動の一致は Moto の実装に依存する
  - DLQ から本体キューへ戻す操作（`StartMessageMoveTask`）に対応していない
- 備考: 今回のテストは、先に Moto で試作した。

### 選択肢D: dev 環境（実際の AWS）だけで確認する

- 概要: これまでどおり、デプロイしてから手作業で確認する。
- メリット:
  - 本物なので、IAM やイベントソースマッピングも含めて確認できる
- デメリット:
  - DLQ の確認に 1 回 10 分弱かかる
  - デプロイした AWS リソースの料金と、後片付けが必要になる

### サービスの対応範囲の比較

2026-12-29 時点の公式の一覧を集計し、一部は AWS Emulator 1.0.1425 と Moto 5.2.7.dev で実際に操作して確かめた。LocalStack は公式の一覧だけで比べている。

#### 対応サービス数

| | AWS Emulator | LocalStack | Moto |
| --- | --- | --- | --- |
| サービス数 | 約 370 | Hobby 36 / Base 59 / Ultimate 112 | 約 165 |
| 数え方 | 公式の再現度テストに出てくる 380 サービスのうち、1 件以上合格した 373 | 公式のプラン別対応表の行数（公式の表記は 30+ / 55+ / 110+） | 公式の一覧で、1 つ以上の操作が実装済みのサービス（操作は計 3,730） |
| 未対応の操作を呼んだとき | HTTP 501 `NotImplemented` | 未確認 | HTTP 500 になった |

> **注意**: 数え方が違うので、数の大小だけでは比べられない。また「対応」は、そのサービスの全機能が使えるという意味ではない。Moto の場合、SQS は操作の 86% を実装しているが、EC2 は 27%、Connect は 2% にとどまる。

#### このリポジトリで使うサービス

SQS、DynamoDB、Lambda、CloudWatch、CloudFormation は、3 つとも対応している（LocalStack は無料の Hobby プランでも対応）。**サービスの数は、今回の選定では決め手にならない。** ただし、SQS の操作には後述の差がある。

| サービス | AWS Emulator の再現度テスト（合格 / 全体） | Moto の実装率（操作数） |
| --- | --- | --- |
| SQS | 2,179 / 2,343（93%） | 86% |
| DynamoDB | 3,712 / 3,886（96%） | 62% |
| Lambda | 4,071 / 4,647（88%） | 50% |
| CloudFormation | 2,447 / 5,972（41%） | 35% |

左は AWS と同じ結果になったテストの割合、右は実装済みの操作の割合で、別の指標である。左右の数字は比べられない。左は、リリースに付属する `scores.json.gz` を、テストに含まれるサービスごとに集計した。複数のサービスを使うテストは、それぞれに数えている。

CloudFormation の合格率は 41% と低い。CDK でエミュレーターにデプロイする場合は、失敗する可能性を見込んでおく。

#### 業務でよく使うサービスで、AWS Emulator だけが対応していた操作

EC2、S3、RDS、ECS など主要なサービス自体には、Moto も対応している。差が出るのは、その中の個々の操作である。同じ操作を両方に実行し、Moto は公式の一覧でも未実装であることを確かめた。LocalStack は、操作単位では比べていない。

| サービス | 操作 | 業務での用途 | AWS Emulator | Moto |
| --- | --- | --- | --- | --- |
| **SQS** | `StartMessageMoveTask` | DLQ のメッセージを本体キューへ戻す | ○ 実際に戻った | × |
| Step Functions | `TestState` | ステートを 1 つだけ試す | ○ | × |
| CloudWatch | `PutCompositeAlarm`、`DescribeAlarmHistory` | 複合アラーム、アラーム履歴 | ○ | × |
| CloudWatch Logs | `PutQueryDefinition` | Logs Insights のクエリ保存 | ○ | × |
| CloudTrail | `LookupEvents` | 操作履歴の検索 | ○ 直前の操作が返った | × |
| CloudFront | `CreateCachePolicy` | キャッシュポリシーの作成 | ○ | × |
| ElastiCache | `CreateServerlessCache` | サーバーレスキャッシュの作成 | ○ | × |
| WAF（v2） | `ListAvailableManagedRuleGroups` | マネージドルールの一覧 | ○ | × |
| EKS | `ListAccessPolicies` | アクセスポリシーの一覧 | ○ | × |
| IAM | `SimulateCustomPolicy` | ポリシーの試し評価 | ○ | × |
| Systems Manager | `DescribeInstanceInformation` | 管理対象インスタンスの一覧 | ○ 空の一覧 | × |
| Bedrock | `Converse` | 生成 AI の呼び出し | △ 応答は固定文で、モデルは動かない | × |

SQS の差は、このリポジトリにも関係する。[既存の手順書](../sqs-条件付き書き込み-dlq-手順.md)の 5 章にある「DLQ から本体キューへ戻す」は、AWS Emulator なら手元で試せるが、Moto では試せない。

#### コンテナ、生成 AI、CI/CD、監視はどこまで動くか

API が応答するかだけでなく、実際に動くかを確かめた。AWS Emulator は 1.0.1425、Moto は 2026-12-29 時点の `latest` イメージを使った。LocalStack は動かしておらず、必要なプランだけを載せる。

| サービス | AWS Emulator | Moto | LocalStack |
| --- | --- | --- | --- |
| ECR | ○ `docker push` でき、そのイメージを Fargate で使えた | △ リポジトリの作成まで確認。push は未確認 | Base |
| ECS（Fargate） | ○ コンテナが動き、終了コードとログが取れた。nginx と Node.js の HTTP サーバーも `RUNNING` になった | △ タスクの状態が変わるだけ。存在しないイメージでもエラーにならない | Base |
| EKS | △ `kubectl` で接続でき、単発の Pod は動いた。nginx の Deployment は `StartError` で起動しなかった | △ クラスターの作成だけ。接続先は応答しない | Ultimate |
| Bedrock | △ API の形は返るが、モデルは動かない。文章は固定文で、確認した範囲の埋め込みの値は 0 だった | × `Converse`、モデル一覧、ガードレール作成が未実装 | Ultimate |
| CodeCommit | ○ ファイルの登録と取得ができた | △ リポジトリの作成だけ | Base |
| CodeBuild | △ コマンドが動き、失敗すれば `FAILED` になる。`node`、`npm`、`python3`、`docker` は入っていない | × コマンドは動かず、`exit 1` でも `SUCCEEDED` になる | Base |
| CodeDeploy | ○ Lambda のエイリアスが新しいバージョンに切り替わった | △ `Created` のまま進まない | Ultimate |
| CodePipeline | ○ S3 → CodeBuild の 2 段階が成功した | △ 作成と開始はできる。状態の取得は未実装 | Ultimate |
| CloudWatch | ○ メトリクスの集計、しきい値による `ALARM` への変化、グラフ画像（PNG）の取得ができた | △ 集計はできる。アラームは `OK` のまま。グラフ画像は未実装 | Hobby |
| CloudWatch Logs | ○ Logs Insights の絞り込みと集計が正しく動いた | △ 絞り込みと集計が無視され、全件が返った | Hobby |

補足:

- Fargate は、`assignPublicIp` を付けないとイメージを取得できず `CannotPullContainerError` になった。設定漏れをデプロイ前に見つけられる。
- ECR と EKS は、`9297` とは別のポートで接続を受ける。使うには起動時に `EMULATOR_LISTENER_PORT_RANGE` とポートの公開が必要で、今の `emulator.sh` には入っていない。
- Fargate の Node.js は `process.version` が `undefined` になった。本物の Node.js と同じとは限らないので、アプリの互換性はここでは判断できない。
- CloudWatch のダッシュボードは API で作成できるが、AWS マネジメントコンソールのような画面の案内は、確認した公式ドキュメントにはなかった。確認は AWS CLI か SDK で行う。

#### サービスごと Moto が未対応で、AWS Emulator で使えるもの

同じ AWS CLI のコマンドを両方に実行した。Moto は、公式の一覧でも次のサービスを未実装としている。

| サービス | AWS Emulator で成功した操作 | Moto | LocalStack で必要なプラン |
| --- | --- | --- | --- |
| Redshift Serverless | 名前空間の作成と一覧 | × | 対応表に記載なし |
| Verified Permissions | ポリシーストアの作成と一覧 | × | Ultimate |
| CodeArtifact | ドメインの作成と一覧 | × | Base |
| Amplify | アプリの作成と一覧 | × | Ultimate |
| IAM Access Analyzer | アナライザーの作成と一覧 | × | 対応表に記載なし |
| Keyspaces | キースペースの作成と一覧 | × | 対応表に記載なし |
| EventBridge Schemas | レジストリの作成と一覧 | × | 対応表に記載なし |
| Translate | 翻訳（ただし品質は本物と異なる） | × | 対応表に記載なし |
| Cloud Control API | リソースの一覧 | × | Hobby |
| MWAA（Managed Airflow） | 環境の一覧 | × | Ultimate |
| MediaConvert | キューの一覧 | × | Ultimate |
| Global Accelerator、App Runner、Lightsail、AppFlow | 一覧 | × | 対応表に記載なし |
| CodeConnections（GitHub などとの接続） | 接続の作成 | × | Base |
| Data Lifecycle Manager、Compute Optimizer、Control Tower、Image Builder、Storage Gateway、ECR Public、Application Signals | 一覧や状態の取得 | × | 対応表に記載なし |

- 確かめたのは表の操作だけで、サービス全体が使えることの確認ではない。特に「一覧」だけのものは、作成や実行を試していない。
- **API が応答しても、中身が本物と同じとは限らない。** Translate は `hello` を「こんにちは」と訳したが、長い文は「その 注文 でした 動く へ…」のような単語の置き換えになった。
- X-Ray は、Moto でもトレースの送信はできる。グループの作成やサンプリングルールの取得は未実装だった。
- 旧版の WAF（`waf`）と Location の地図一覧（`ListMaps`）は、AWS Emulator でも `NotImplemented` になった。

### 比較表

このリポジトリの用途に限った評価で、一般的な優劣ではない。B は起票時点で試していないので、公開情報だけで評価した。

| 判断基準 | A: AWS Emulator | B: LocalStack | C: Moto | D: dev 環境だけ |
| --- | --- | --- | --- | --- |
| 安全性 | ○ | ○ | ○ | △ |
| 再現性 | ○ | ○ | ○ | ◎ |
| 速さ | ◎（13 件で約 20 秒） | ○ | ○ | ×（DLQ の確認に 10 分弱） |
| コストと利用条件 | ◎ | △ | ◎ | △ |
| 保守性 | ○（AWS が提供） | ○ | ○ | ◎ |

## 4. 決定内容

**選択肢A（AWS Emulator）を、ローカルの結合テストに採用する。dev 環境での確認は、範囲を絞って続ける。**

採用理由:

- **再現性と速さ**: 条件付き書き込み、再配信の判定、3 回失敗後の DLQ への移動を約 20 秒で確認できた。ハンドラーをわざと壊すと、対応するテストが落ちることも確認した。
- **コストと利用条件**: 追加料金、アカウント登録、認証トークンがいずれも不要。
- **安全性**: 接続先がローカルでなければテストを 1 件も走らせない仕組み（`guard.ts`）を用意した。

採用しなかった理由:

- **B（LocalStack）**: 業務で使うと有料プランが必要になる。今回使うのは SQS と DynamoDB だけで、費用に見合う利点がない。
- **C（Moto）**: 今のテストの要件は満たせる見込みだが、AWS が提供する A で同じテストが通ったため、公式のほうを選んだ。DLQ から戻す操作を試せないことも理由になる。A に問題が出た場合の代替候補とする。
- **D（dev 環境だけ）**: 時間がかかり、変更のたびに実行できない。ただし、エミュレーターで確認できない項目には引き続き必要。

役割分担:

| 確認する内容 | 確認する場所 |
| --- | --- |
| 本文の検証、重複注文、再配信の判定、部分的な失敗、DLQ への移動 | AWS Emulator |
| IAM の権限、イベントソースマッピング、Lambda 上での実行、アラーム | dev 環境 |

## 5. 影響・結果（Consequences）

### 良い影響

- ハンドラーを変更した直後に、手元で重複防止と DLQ への移動を確認できる。
- AWS にデプロイしなくてもテストできるので、その分の料金がかからない。
- テストケースと期待結果が、コードと仕様書の両方に残る。

### 悪い影響・トレードオフ

- 開発者ごとに Docker とイメージの準備が必要になる。
- テスト用のテーブルとキューは `helpers.ts` で別に定義しており、CDK の定義を変えても自動では反映されない。
- Lambda の受信処理を `poll()` で代用しているため、本番とは動く仕組みが異なる。

### リスクと対策

| リスク | 影響度 | 発生可能性 | 対策 |
| --- | --- | --- | --- |
| エミュレーターで通っても、実際の AWS で失敗する | 高 | 中 | 上の役割分担に従い、リリース前に dev 環境で確認する |
| 誤って実際の AWS に接続する | 高 | 低 | `emulator.sh run` で認証情報を切り替え、`guard.ts` で接続先を確認する |
| エミュレーターの更新で挙動が変わる | 中 | 中 | 実施記録にバージョンを残す。期待値は変えず、差異を記録する |
| 可視性タイムアウトが 1 秒と短く、負荷が高いとテストが不安定になる | 低 | 低 | 再実行して切り分ける。続くようなら秒数を延ばす |
| エミュレーターの提供が止まる、または必要な機能に対応しない | 中 | 低 | テストは AWS SDK の標準的な使い方で書いてあるので、Moto への切り替えを検討する |

## 6. 実施計画（任意）

- [x] エミュレーターの起動スクリプトと `guard.ts` を作る
- [x] テスト 13 件を作り、成功することを確認する
- [x] 実装マニュアルとテスト仕様書を作る
- [ ] この ADR を承認し、ステータスを Accepted にする
- [x] `cdk-app/package.json` と `package-lock.json` の変更をコミットする
- [x] 比較用に、LocalStack 版のテスト（`test/localstack`、`npm run test:localstack`）を追加する
- [ ] LocalStack 版のテストを実行し、結果をテスト仕様書と Qiita 記事に記録する
- [ ] CI で実行するか決める
- [ ] CDK でのエミュレーターへのデプロイを検証するか決める
- 見直しタイミング: 承認から半年後、使う AWS サービスが増えたとき、エミュレーターのメジャーバージョンが上がったとき

## 7. 参考資料

- [AWS Emulator の発表記事（AWS News Blog）](https://aws.amazon.com/blogs/aws/test-your-applications-against-aws-locally-with-aws-emulator/)
- [AWS Emulator: Docker での始め方](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-docker.html)
- [AWS Emulator: 再現度](https://docs.aws.amazon.com/emulator/latest/userguide/fidelity.html)
- [AWS Emulator: セキュリティ](https://docs.aws.amazon.com/emulator/latest/userguide/security.html)
- [LocalStack: 単一イメージへの移行](https://blog.localstack.cloud/localstack-single-image-next-steps/)
- [LocalStack: 2026 年の料金変更](https://blog.localstack.cloud/2026-upcoming-pricing-changes/)
- [AWS Emulator: リリースと再現度のスコア](https://github.com/aws/aws-emulator/releases/tag/v1.0.1425)
- [LocalStack: プラン別の対応サービス](https://docs.localstack.cloud/aws/licensing/)
- [LocalStack: 料金](https://www.localstack.cloud/pricing)
- [Moto: サーバーモード](https://docs.getmoto.org/en/latest/docs/server_mode.html)
- [AWS Emulator: Docker でのリソース用ポートの公開](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-docker.html)
- [Moto: 実装済みの操作の一覧](https://github.com/getmoto/moto/blob/master/IMPLEMENTATION_COVERAGE.md)
- [Moto: ライセンス](https://github.com/getmoto/moto/blob/master/LICENSE)

## 変更履歴

| 日付 | 変更内容 | 変更者 |
| --- | --- | --- |
| 2026-12-29 | 初版作成 | （要記入） |
| 2027-01-01 | 番号をそろえて ADR フォルダへ移動。LocalStack 版のテストの追加を反映 | |
