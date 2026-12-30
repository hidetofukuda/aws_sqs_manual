# Innovation Sandbox on AWS 構築手順（作業メモ）

- AWS 公式ガイド: <https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/solution-overview.html>
- GitHub: <https://github.com/aws-solutions/innovation-sandbox-on-aws>
- 目安: デプロイだけで約 60 分。Cost Explorer の反映に約 24 時間かかるので、0 の作業は前日までに

## アカウントの対応表（CloudFormation を開く前に確認）

| アカウント | AWS アカウント ID | 役割・配置するスタック |
|---|---:|---|
| 管理アカウント | `650513441776` | Organizations / IAM Identity Center / AccountPool・IDC |
| Hub アカウント | `498180891191` | Data・Compute |
| sandbox1 | `845046622636` | アカウントプールに入れる sandbox 用アカウント |
| sandbox2 | `356929396541` | アカウントプールに入れる sandbox 用アカウント |

**スタックを作る直前に、AWS コンソール右上のアカウント IDをこの表と照合する。** AccountPool・IDC は管理アカウント、Data・Compute は Hub アカウントで作成する。sandbox1・sandbox2 にはスタックを作成しない。

ここでいう「作成アカウント」は、ログインに使ったユーザーではなく、AWS コンソールで現在選択している作成先アカウント。IAM Identity Center ポータルにログインした後、対象アカウントとPermission Setを選ぶ。Compute の場合は `sandboxHub (498180891191)` を選び、管理アカウントID `650513441776` はパラメータ欄に入力する値。

## 0. 前日までにやること

- [◯] 使うバージョンを [GitHub Releases](https://github.com/aws-solutions/innovation-sandbox-on-aws/releases) で確認してメモ
- [◯] ホームリージョンを決める（例: ap-northeast-1）。全スタックと IAM Identity Center をこのリージョンにそろえる
- [◯] アカウントを用意する
  - 管理アカウント（Organizations / Identity Center / AccountPool・IDC スタック）
  - Hub アカウント（Data・Compute スタック、専用で用意）
  - サンドボックス用アカウント × 1〜2 個（プールに入れる）
- [◯] 全アカウントを Organizations に参加させる
- [◯] Organizations で SCP を有効化
  - 理由: サンドボックス用アカウントで使えるリージョンやサービスを SCP で制限するため
  - **管理アカウント**で「AWS Organizations」→ 左メニュー「ポリシー」→「サービスコントロールポリシー」を開く
  - 「サービスコントロールポリシーを有効にする」を押す（すでに有効なら、ポリシー一覧が表示される）
  - 有効にできない場合: 「設定」で組織の機能セットが「すべての機能」か確認（「一括請求」のみだと SCP は使えない）
  - 有効化しただけでは何も制限されない（全許可の `FullAWSAccess` が自動で付く）。自分でポリシーを作る必要はない（AccountPool スタックが作る）
  - CLI の場合

    ```bash
    # ルート ID（r-xxxx）と現在の状態を確認。SERVICE_CONTROL_POLICY が ENABLED なら完了
    aws organizations list-roots --profile <management-profile>

    # 有効化
    aws organizations enable-policy-type \
      --root-id r-xxxx --policy-type SERVICE_CONTROL_POLICY \
      --profile <management-profile>
    ```

  - ルート ID は AccountPool スタックの `Parent OU Id` でも使うのでメモ
    - 画面で確認: 管理アカウントの「AWS Organizations」→「AWS アカウント」→ 組織構造の一番上「Root」の下に表示される `r-` で始まる文字列
- [ ] 管理アカウントで Cost Explorer を有効化（反映まで約 24 時間）
  - 理由: リースごとの利用額を Cost Explorer から取得するため
  - 管理アカウントにログイン → 「Billing and Cost Management」を開く
  - 左メニューの「Cost Explorer」を開く（初回は「Cost Explorer を起動」が出たら押す）
  - 「データ準備中」のような表示なら有効化は完了。約 24 時間待つ
  - 翌日もう一度開いて、グラフが表示されれば OK
  - 有効化は画面からのみ（CLI / API では不可）
- [ ] Hub アカウントの Lambda 同時実行数クォータを確認（1000 以上必要。予約済み枠を差し引いた未予約枠も確認）
  - 理由: 新しいアカウントは 10 など低い値になっていることがある
  - **Hub アカウント**にログインし、右上を**ホームリージョン**に切り替え（クォータはリージョンごと）
  - 「Service Quotas」→「AWS のサービス」→「AWS Lambda」→「Concurrent executions」を開く
  - 「適用されたクォータ値」を見る（「デフォルト値」の 1000 ではないので注意）
    - 1000 以上: クォータは OK。さらに下の CLI で `UnreservedConcurrentExecutions` も確認する
    - 1000 未満: 「アカウントレベルでの引き上げをリクエスト」→ `1000` を入力して申請（1000 で受け付けられなければ `1001`）
  - 「クォータリクエストの履歴」で状況を確認。承認まで数日かかることもあるので早めに申請
  - CLI で確認する場合（`<hub-profile>` は Hub アカウントのプロファイル名）

    ```bash
    # 現在の値を確認
    aws lambda get-account-settings \
      --region ap-northeast-1 --profile <hub-profile> \
      --query 'AccountLimit.{ConcurrentExecutions:ConcurrentExecutions,UnreservedConcurrentExecutions:UnreservedConcurrentExecutions}'

    # 1000 未満なら引き上げを申請
    aws service-quotas request-service-quota-increase \
      --service-code lambda --quota-code L-B99A9384 \
      --desired-value 1000 \
      --region ap-northeast-1 --profile <hub-profile>
    ```

- [◯] AWS RAM: Organizations 内のリソース共有を有効化
  - 理由: 組織内のアカウント間でリソースを共有できるようにするため
  - **管理アカウント**で「Resource Access Manager」→ 左メニュー「設定」を開く
  - 「AWS Organizations との共有を有効にする」にチェック →「設定を保存」
  - Organizations の「サービス」画面からではなく、RAM 側で有効化する
  - CLI の場合: `aws ram enable-sharing-with-aws-organization --profile <management-profile>`
- [◯] CloudFormation StackSets: Organizations との信頼されたアクセスを有効化
  - 理由: 管理アカウントから、組織内の各アカウントへまとめてスタックを配れるようにするため
  - **管理アカウント**で「CloudFormation」→ 左メニュー「StackSets」を開く
  - 上部に「信頼されたアクセスを有効にする」の案内が出たら押す（出なければ有効化済みの可能性が高い。下の CLI で確認）
  - Organizations の「サービス」画面からではなく、CloudFormation 側で有効化する（必要なロールも一緒に作られる）
  - CLI の場合

    ```bash
    # 現在の状態を確認。ENABLED なら完了
    aws cloudformation describe-organizations-access \
      --region ap-northeast-1 --profile <management-profile>

    # 有効化
    aws cloudformation activate-organizations-access \
      --region ap-northeast-1 --profile <management-profile>
    ```

- [◯] IAM Identity Center を組織単位で有効化（ホームリージョンで）
  - **管理アカウント**で、右上を**ホームリージョン**に切り替えて「IAM Identity Center」を開く
  - 未設定なら「有効にする」→ AWS Organizations と一緒に使う方（組織インスタンス）を選ぶ
  - 設定済みなら「設定」でリージョンを確認。ホームリージョンと違う場合は、**ホームリージョンの方を Identity Center に合わせる**（Identity Center の作り直しはユーザーや権限が消えるため避ける）
- [ ] メール通知を使うなら Hub アカウントで SES を設定（SNS だけなら不要）
  - 理由: リースの承認依頼や予算アラートをメールで送るため
  - **Hub アカウント**で、右上を**ホームリージョン**に切り替えて「Amazon SES」を開く（設定はリージョンごと）
  - 送信元を登録: 「ID」→「ID の作成」→「E メールアドレス」→ 届いた確認メールのリンクを押す → 「検証済み」になれば OK
  - 初期状態は「サンドボックス」: 検証済みの宛先にしか送れず、1 日 200 通まで
  - 自分だけの検証なら、**本番アクセスなしでも試せる**
    - 受信する側（Admin / Manager / User 用）のメールアドレスも、同じ手順で「ID」に登録して検証する
  - 検証していない宛先にも送るなら、本番アクセスを申請
    - 「アカウントダッシュボード」→「本番アクセスをリクエスト」
    - メールタイプ: 「トランザクション」
    - ウェブサイトの URL と、用途（例: 社内の検証環境の貸し出しに関する通知。宛先は登録ユーザーのみ）を入力
    - 最初の返答の目安は 24 時間以内。追加の質問が来ることもある
  - 送信元アドレスはメモ（Web 画面の通知設定で使う）

## 1. SAML アプリを作る（管理アカウント / スタックより先に）

- [ ] IAM Identity Center にカスタム SAML 2.0 アプリを作成
  - 手順: [AWS 公式ガイド: Create a SAML 2.0 application](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/create-saml-app.html)
  - **SAML ファイルはアップロードしない**。Application metadata は「Manually type your metadata values」を選ぶ
  - Data スタック作成前なら、次の仮の値をそのまま入力（本物の値はまだないため）
    - Application ACS URL: `https://placeholder.example.com/saml2/idpresponse`
    - Application SAML audience: `urn:amazon:cognito:sp:placeholder`
    - 画像にある IAM Identity Center のメタデータファイル／証明書のダウンロードは、この2項目に入力する値ではない。このソリューションではファイルをアップロードせず、下記のメタデータ URL を使う
  - 作成後、アプリ詳細に表示される **IAM Identity Center SAML metadata URL** をコピーする
    - これはファイルではなく URL。Data スタックの `SAML Metadata URL` パラメータに入力する
  - Data スタックがすでに作成済みなら、仮の値ではなく出力の `CognitoAcsUrl` と `CognitoAudience` を最初から入力する
- [ ] 作った値（アプリの情報）をメモ → スタックのパラメータで使う

## 2. スタックをデプロイ（順番厳守）

- 手順全体: [AWS 公式ガイド: Launch the stacks](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/launch-the-stack.html)
- 起動リンクは us-east-1 が既定 → コンソール右上でリージョンを切り替えてから作成
- 画像の「Amazon S3 URL」には、作成するスタックに対応した AWS 公式テンプレート URL を指定（自分の S3 バケットではない）
  - AccountPool: `https://solutions-reference.s3.amazonaws.com/innovation-sandbox-on-aws/latest/InnovationSandbox-AccountPool.template`
  - IDC: `https://solutions-reference.s3.amazonaws.com/innovation-sandbox-on-aws/latest/InnovationSandbox-IDC.template`
  - Data: `https://solutions-reference.s3.amazonaws.com/innovation-sandbox-on-aws/latest/InnovationSandbox-Data.template`
  - Compute: `https://solutions-reference.s3.amazonaws.com/innovation-sandbox-on-aws/latest/InnovationSandbox-Compute.template`
- 4 スタックとも **Namespace は同じ値**（例: `myisb`）

### 2-1. [AccountPool（管理アカウント）](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/step1-deploy-accountpool-stack.html)

- CloudFormation を開くアカウント: 管理アカウント `650513441776`
- [◯] Namespace: `myisb`
- [◯] Hub Account Id: `498180891191`
- [◯] Parent OU Id: ルート ID（`r-xxxx`）か親 OU の ID
- [◯] Account Pool OU Name: 空欄（→ `myisb_InnovationSandboxAccountPool`）
- [◯] ISB Managed Regions: `us-east-1,ap-northeast-1`（**us-east-1 は必須**）
- [◯] 他のオプションは既定のまま
- [◯] CREATE_COMPLETE を確認、かかった時間をメモ

### 2-2. IDC（管理アカウント）

- CloudFormation を開くアカウント: 管理アカウント `650513441776`
- [ ] [AWS 公式ガイド: Step 2 Deploy the IDC stack](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/step2-deploy-idc-stack.html) のパラメータ表を見ながら入力 → 入力値をメモ（記事の TODO 用）
- 画面に表示される主なパラメータ
  - Namespace: AccountPool と同じ `myisb`
  - Org Management Account Id: 管理アカウント `650513441776`
  - Hub Account Id: Hub アカウント `498180891191`
  - Identity Store Id: IAM Identity Center の「設定」→「Identity source」タブにある `Identity Store ID`（`d-` で始まる値）
  - SSO Instance Arn: 同じ「設定」ページの「Details」にある `Instance ARN`（`arn:aws:sso:::instance/ssoins-...`）
  - Admin / Manager / User Group Name: すべて空欄でよい。Namespace が `myisb` なら `myisb_IsbAdminsGroup` / `myisb_IsbManagersGroup` / `myisb_IsbUsersGroup` が作成される
- [ ] 完了後、Identity Center にグループが 3 つできたか確認
  - `myisb_IsbAdminsGroup` / `myisb_IsbManagersGroup` / `myisb_IsbUsersGroup`

### 2-3. Data（Hub アカウント）

- CloudFormation を開くアカウント: Hub アカウント `498180891191`
- [ ] [AWS 公式ガイド: Step 3 Deploy the Data stack](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/step3-deploy-data-stack.html) を見ながら入力
  - Namespace: AccountPool と同じ `myisb`
  - SAML Metadata URL: SAML アプリ詳細の **IAM Identity Center SAML metadata URL**（ダウンロードしたファイルではなく URL）
  - AWS Access Portal URL: IAM Identity Center の Dashboard → Settings summary に表示される URL
- `SamlIdentityProvider... CREATE_FAILED` で `Non-ok status code 400 returned by metadata source` が出た場合
  - Data スタックの `SAML Metadata URL` が誤っている可能性が高い。URL に `/saml/assertion/` が含まれていたらメタデータURLではない
  - IAM Identity Center の対象アプリ詳細から **IAM Identity Center SAML metadata URL** をコピーし直す。ACS URL や AWS Access Portal URL ではなく、URLを手で書き換えない
  - 作成失敗後はロールバック完了を待つ。スタックが `ROLLBACK_COMPLETE` になったら、失敗した Data スタックだけを削除して、正しい URL で再作成する
  - `AWS::CDK::Metadata` / `Custom::ConfigMigrator` はリソースインポート非対応。このエラーが出たら「リソースのインポート」ではなく、「スタックの作成」から新規作成する
- [ ] 出力タブの値をメモ（SAML アプリの更新で使う）
  - 後で使う `CognitoAcsUrl` と `CognitoAudience` を控える

### 2-4. Compute（Hub アカウント）

- **CloudFormation を開くアカウント（スタックの作成先）: Hub アカウント `498180891191`**
- [ ] [AWS 公式ガイド: Step 4 Deploy the Compute stack](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/step4-deploy-compute-stack.html) を見ながら入力
  - Namespace: AccountPool と同じ `myisb`
  - Org Management Account Id: 管理アカウント `650513441776`（パラメータ値。コンソールで選ぶアカウントではない）
  - IDC Account Id: IAM Identity Center がある管理アカウント `650513441776`（委任管理を設定している場合は、その委任管理アカウントID。これもパラメータ値）
  - Allow Listed IP Ranges: 既定値のまま（全 IPv4 アドレスを許可する値。特定の送信元だけに制限する場合は、その固定グローバル IP の CIDR を指定）
  - Use Stable Tagging: `Yes` のまま
  - Accept Solution Terms of Use: `Accept` と入力（必須）
  - Custom Domain Name / Custom Domain Certificate ARN: 独自ドメインを使わない場合は空欄
  - Force configuration update / Delegated SES Identity ARN: 初回は既定値のまま（`0` / 空欄）
- [◯] 出力タブの `ResolvedUrl` をメモ（Web 画面の URL）
- Compute の `LogArchivingFunction... CREATE_FAILED` で `ReservedConcurrentExecutions ... UnreservedConcurrentExecution below its minimum value of [10]` が出た場合
  - Lambda アカウント全体の同時実行数に対し、予約済み枠が多く、新しい関数を作ると未予約枠が10未満になるエラー。IAM権限エラーではない
  - Hub アカウント `498180891191` の東京リージョンで、上記CLIの `ConcurrentExecutions`（上限）と `UnreservedConcurrentExecutions`（未予約枠）を確認する
  - 上限が1000未満ならクォータ引き上げを申請する。上限が1000以上でも失敗する場合は、既存Lambdaの予約済み同時実行数を調べ、影響を確認して不要な予約枠を減らすか、クォータをさらに引き上げる。作成後も未予約枠が最低10残る必要がある
  - 予約済み同時実行数の説明はAWS公式の[Configuring reserved concurrency](https://docs.aws.amazon.com/lambda/latest/dg/configuration-concurrency.html)を参照する
- Compute の `SandboxAgentAgentWorkerLambdaFunctionRole... CREATE_FAILED` で `UnauthorizedTaggingOperation` / `iam:CreateRole` が出た場合
  - エラーに表示された実行者はHubアカウント `498180891191` の `AWSReservedSSO_DevAdmin_...`。この権限でLambda実行ロールを作る `iam:CreateRole` が許可されていない。スタック作成先の間違いではない
  - 今回の原因: Hubで使っていた PowerUser 権限では `iam:CreateRole` が許可されなかった。管理者権限を追加してデプロイする場合は、完了後に不要な管理者権限を外し、最小限のデプロイ権限に戻す
  - **確認場所**: IAM Identity Center の管理アカウント `650513441776` で IAM Identity Center を開く → Multi-account permissions → AWS accounts → `sandboxHub (498180891191)` → Permission sets。`DevAdmin` が割り当てられているか確認
  - **許可の確認**: Multi-account permissions → Permission sets → `DevAdmin` → Permissions を開き、AWS managed policy / inline policy / customer managed policy に `iam:CreateRole` の許可があるか確認する。エラーで明示されている不足アクションは `iam:CreateRole`
  - 許可がなければIdentity Center管理者に、承認されたデプロイ用権限をPermission Setへ追加し、Hubアカウントへ再プロビジョニングしてもらう。生成済みの `AWSReservedSSO_...` ロールをIAMから直接編集しない
  - 変更後はサインアウトして再ログインし、Hubアカウントで `DevAdmin` を選び直す。IAMロール作成・タグ付け権限の詳細はAWS公式の[CloudFormation tagging permission error の手順](https://repost.aws/knowledge-center/cloudformation-tagging-permission-error)、Permission Setの変更は[View and change a permission set](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtoviewandchangepermissionset.html)を参照する
- Compute の `IsbRestApiWafWafLogGroup... CREATE_FAILED` で `AWS::Logs::LogGroup ... already exists` が出た場合
  - 同じアカウント・リージョンに、WAF ログ用の `aws-waf-logs-isb-myisb-blocked-requests` が既にあるという意味
  - コンソール右上のリージョンとアカウントを確認する。今回の画像は `ap-northeast-1`（東京）・Hub アカウント `498180891191` で、一覧は0件
  - ここに見つからない場合は、CloudFormationで失敗した Compute スタックのアカウントとリージョンも確認する。ログ確認画面と一致していること、イベントが今回の作成失敗のものかを確かめる
  - 同じ場所で一覧が0件なら、ロググループを削除しない。ロールバック後に既に消えた可能性があるため、再発時はCloudTrailで該当時刻の `CreateLogGroup` イベントと作成元を確認する
  - 対象ロググループを開き、既存の CloudFormation スタックが所有していないか、必要なログがないか確認する
  - 別の稼働中スタックが使っている場合は削除しない。以前の失敗した Compute スタックの残骸で、不要と確認できた場合に限り、このロググループだけを削除して再試行する
  - 初回作成が `ROLLBACK_COMPLETE` になったスタックには再実行ボタンがない。正しいアカウント・リージョンを確認して失敗した Compute スタックだけを削除し、削除完了後に「スタックの作成」から同じテンプレート・パラメータで作り直す（「リソースのインポート」は選ばない）
  - スタックが `ROLLBACK_FAILED` の間は、まだ削除・再作成の手順に進まない。CloudFormation のイベントでロールバック失敗の原因を確認し、状態が変わってから対処する
  - Namespace は4スタックで共通なので、Compute だけ別の値に変更しない
- Compute の `ISB-ParseJsonConfiguration...` が `ssm:GetParameter` の権限エラーになった場合
  - エラー内の `assumed-role` のアカウントIDは Compute の実行アカウント、SSM パラメータARN内のアカウントIDは IDC 設定パラメータの所有アカウント
  - 今回のログは実行元 `650513441776`（管理アカウント）から、パラメータ所有元 `498180891191`（Hub アカウント）を読もうとしている。期待する向きは逆（Compute は Hub、IDC パラメータは管理）
  - 正しい配置は IDC スタックが IAM Identity Center のある管理アカウント、Data / Compute スタックが Hub アカウント。IDC スタックの `Hub Account Id` は `498180891191`
  - SSM の権限を手動で追加せず、スタックの配置とアカウントIDを直してから再試行する。失敗したスタックはロールバック完了後に対象を確認して削除する

## 3. Identity Center の後設定（管理アカウント）

- [ ] SAML アプリの属性マッピングを設定
  - [AWS 公式ガイド: Map application attributes](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/map-application-attributes.html) のとおり、Subject を設定
    - Maps to this string value or user attribute in IAM Identity Center: `${user:email}`
    - Format: `emailAddress`
- [ ] SAML アプリに 3 グループを割り当て（一覧に出ないので `myisb` で検索）
- [ ] グループにユーザーを追加
  - 検証用に 3 ユーザー作ると楽: Admin 用 / Manager 用 / User 用
- [ ] Data / Compute スタックの出力値で SAML アプリの設定を更新
  - [AWS 公式ガイド: Update the SAML application configuration](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/update-saml-app-config.html)
  - Application ACS URL: Data スタックの `CognitoAcsUrl`
  - Application SAML audience: Data スタックの `CognitoAudience`
  - Application start URL: Compute スタックの `ResolvedUrl`

## 4. Web 画面の初期設定（Admin でログイン）

- [ ] `ResolvedUrl` を開く → Cognito → Identity Center でログイン
- [ ] Settings > General でメンテナンスモードを OFF（初期は ON）
- [ ] Settings の既定値を確認（最大予算 50 USD / 最大期間 168h / 1 人 3 リース）
- [ ] 必要なら通知先（SES / SNS）を設定

## 5. アカウントをプールに登録

- [ ] 管理アカウントの Organizations で、サンドボックス用アカウントを `myisb_InnovationSandboxAccountPool` 配下の **Entry** OU に移動
- [ ] Web 画面 Administration > Accounts > Add accounts
- [ ] アカウントを選択 → Register → Submit
- [ ] 状態が Available になるのを待つ
- [ ] Quarantine になったら
  - CloudWatch Logs Insights の `AccountCleanupLogs` で失敗リソースを確認
  - AppConfig（`InnovationSandboxData-Config-Application` / `...-NukeConfigHostedConfiguration`）に除外フィルタを追加
  - Retry cleanup
  - 原因と対処を記事用にメモ

## 6. 動作確認（記事の 4 章用、各画面でスクショ）

- [ ] Manager でリーステンプレート作成
  - 承認あり / Public
  - 最大予算 10 USD、5 USD でアラート、8 USD で凍結
  - 最大期間 24h
- [ ] User でリース申請 → Pending Approval になる
- [ ] Manager で Approvals > Approve request(s)
- [ ] User でアクセスポータルから借りたアカウントにログイン
- [ ] 何か作る（S3 バケット 1 個など、安いもの）
- [ ] User でリース終了 → CleanUp → Available に戻るのを確認
- [ ] 作ったリソースが消えているか確認
- [ ] 余裕があれば: 凍結 / Manager による終了 / 期限切れの挙動

## 7. スクショのルール

- `image/` に保存、ファイル名は記事の見出し番号にそろえる（例: `3-1.AccountPool.png`）
- アカウント ID・メールアドレス・URL・ユーザー名はマスク

## 8. 片付け（課金を止める）

- [ ] Settings > General でメンテナンスモード ON
- [ ] Leases で Active / Frozen を全部 Terminate
- [ ] Administration > Accounts で全アカウントを Eject（Quarantine は先に解消）
- [ ] Organizations で Exit OU のアカウントをプール OU の外へ移動
- [ ] スタック削除: Compute → Data → IDC → AccountPool
- [ ] Identity Center の SAML アプリを削除
- [ ] 不要になったサンドボックス用 / Hub アカウントを閉鎖（任意）
- [ ] 数日後に請求を確認

## メモ欄（記事の TODO に転記）

- バージョン:
- 各スタックの所要時間:
- IDC / Data / Compute の入力値:
- ハマったこと:
- 感想（記事 5 章用）:
