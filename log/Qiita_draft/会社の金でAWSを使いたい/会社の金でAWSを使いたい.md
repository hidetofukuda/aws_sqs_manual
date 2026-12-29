---
title: 会社のお金でAWSを試したい ― Innovation Sandbox on AWS を構築して中身を覗いてみた
tags:
  - AWS
  - AWS初心者
  - InnovationSandbox
  - Organizations
  - IAMIdentityCenter
private: true
updated_at: ''
id: null
organization_url_name: null
slide: false
ignorePublish: false
---
<!-- 上記のfront matterは Qiita CLI 用。Web エディタに貼る場合は削除し、タイトルとタグはフォームで入力する -->

<!-- 元記事 -->
<!-- https://aws.amazon.com/jp/solutions/implementations/innovation-sandbox-on-aws/ -->

:::note info
※タイトルで遊んでいます。
この記事は個人の見解で、実在の企業や私の所属組織とは関係ありません。また、会社の経費を私的に使うことをすすめる記事でもありません。「会社が正式に用意してくれる検証環境を作る仕組み」の話です。
:::

会社のお金で、自由に触れる AWS 環境が欲しい。そう思ったことはありませんか？

今回は、AWS が公式に配っている **Innovation Sandbox on AWS** の構築に挑戦しながら、中身をざっと見ていきます。
（先に白状すると、構築は途中で止まっています。どこまで実際に操作したかは、本文中に線を引いて示します）

## ごあいさつ

どうも、nama茶と申します。

会社に勤めて、数十年が経ちます。クラウドを触り始めた頃は「技術書の購入やイベントへの参加が福利厚生でできるなら、自由に触れるクラウド環境も福利厚生に含められないのか」とそんなことを考えていた時期がありました。

実際、クラウドを触りたての頃だと「クラウド破産」という言葉が怖くて、うかつにアカウントを作れない、という人も多かったのではないでしょうか（私もです）。

会社側から見ても、社員に AWS アカウントを渡すのは怖いです。いくら使われるか分からないし、使い終わったリソースが放置されるかもしれない。
この「渡す側の怖さ」を仕組みで減らしてくれるのが Innovation Sandbox on AWS です。

こんな方に向けて書いています。

- 社内に「自由に触れる検証用 AWS 環境」を用意したい方
- AWS を触ってみたいけど、課金が怖くて踏み出せない方（の上司を説得したい方）
- 前提知識: AWS Organizations と IAM Identity Center をなんとなく知っている方

## 結論（先に要点）

- Innovation Sandbox on AWS は、**予算と期間を決めて AWS アカウントを貸し出し、返却されたら中身を全部消して次の人に回す**仕組みです
- 予算超過や期限切れのときに「通知する」「凍結する」「終了する」を自動で動かせるので、クラウド破産の心配はかなり減ります
- ただし、構築にはそれなりの前提条件があり、ソリューション自体にも月数十ドルのコストがかかります

一定のルールを設けることで一部の問題は解決できますが、まだ穴がありそうだな、という印象でした。

## 今日話すこと

1. Innovation Sandbox on AWS って何？
2. 構築する前に準備すること
3. 実際に構築してみる
4. 中身を見てみる（リースの借り方・返し方）
5. 調べて見えてきた穴
6. ハマったところ

おまけで、個人で使う場合のコストも考えてみます。

それでは、いってみましょう。

## 1. Innovation Sandbox on AWS って何？

AWS ソリューションライブラリで公開されている、**一時的なサンドボックス環境を管理するための仕組み**です。CloudFormation でデプロイでき、ソースコードは GitHub で Apache-2.0 ライセンスで公開されています。

イメージは「AWS アカウントのレンタル屋さん」です。

1. 管理者が、空の AWS アカウントをいくつか「プール」に登録しておく
2. 利用者は Web 画面から「この条件で 1 週間使いたい」とリース（貸し出し）を申請する
3. 承認されると、プールからアカウントが 1 つ割り当てられる
4. 予算や期間のしきい値を超えたら、自動で通知・凍結・終了される
5. リースが終わったアカウントは、中のリソースを全部削除してプールに戻る

:::note warn
Innovation Sandbox on AWS は **AWS アカウントを作成も削除もしません**。プールに入れるアカウントは、事前に自分で作って Organizations に参加させておく必要があります。
:::

### 構成

ざっくり、次の 4 つの CloudFormation スタックで構成されています。


| スタック | デプロイ先 | 役割 |
| --- | --- | --- |
| AccountPool | Organizations の管理アカウント | サンドボックス用の OU と SCP を作る |
| IDC | IAM Identity Center のあるアカウント（普通は管理アカウント） | 利用者のグループ（Admin / Manager / User）を作る |
| Data | Hub アカウント | 設定やリース情報を保存する DynamoDB など |
| Compute | Hub アカウント | Web 画面、API、Lambda、Step Functions、アカウント掃除の仕組みなど |

「Hub アカウント」は、ソリューション本体を置くための専用アカウントです。

中で使われているサービスは次のとおりです。

- Web 画面: CloudFront + S3、ログインは Cognito 経由で IAM Identity Center に SAML 連携
- API: API Gateway（WAF 付き）+ Lambda
- データ: DynamoDB
- アカウントの移動: Lambda が Organizations の API で OU 間を移動させる
- 監視と通知: EventBridge、Amazon SES / SNS
- アカウントの掃除: CodeBuild 上で **AWS Nuke** を動かしてリソースを全削除

<!-- 画像: 公式のアーキテクチャ図を貼る場合は引用元を明記する -->

### ロールは 3 種類

IDC スタックをデプロイすると、IAM Identity Center に 3 つのグループが作られます（`<NAMESPACE>` はデプロイ時に決める名前空間です）。

| グループ | ロール | できること |
| --- | --- | --- |
| `<NAMESPACE>_IsbAdminsGroup` | Admin | 全体設定の変更、アカウントの登録・取り出し、メンテナンスモードの切り替え |
| `<NAMESPACE>_IsbManagersGroup` | Manager | リーステンプレートの作成、リース申請の承認・却下、リースの凍結・終了 |
| `<NAMESPACE>_IsbUsersGroup` | User | リースの申請、自分のリースの終了 |

会社に当てはめると、Admin が情シスやクラウド管理チーム、Manager が上長、User が一般社員、という分け方がしっくりきそうです。

## 2. 構築する前に準備すること

ここが一番大変です。公式ドキュメントに載っている前提条件は次のとおりです。

| 前提条件 | 内容 |
| --- | --- |
| AWS Organizations | 組織が作成済みで、使うアカウントがすべて組織に参加していること |
| SCP | Organizations でサービスコントロールポリシーが有効になっていること |
| IAM Identity Center | 組織単位で有効になっていること。全スタックと同じリージョンで有効にする |
| SAML アプリケーション | スタックのデプロイ前に、IAM Identity Center にカスタム SAML 2.0 アプリを作っておく |
| Hub アカウント | ソリューション専用のアカウントを用意する |
| AWS RAM | Organizations 内でのリソース共有を有効にする |
| CloudFormation StackSets | Organizations との信頼されたアクセスを有効にする |
| Cost Explorer | 管理アカウントで有効にする（反映に約 24 時間かかる） |
| Lambda の同時実行数 | クォータが 1000 以上あること |
| メール通知 | Hub アカウントで SES を使う場合は、本番アクセスを申請しておく（検証済みの宛先だけに送るなら、申請なしでも試せる） |

:::note info
東京リージョン（ap-northeast-1）にも対応しています。すべてのスタックと IAM Identity Center は、同じホームリージョンに置く必要があります。
:::

:::note warn
新しく作った AWS アカウントは、Lambda の同時実行数のクォータが 1000 未満になっていることがあります。Service Quotas で確認し、足りなければ引き上げを申請してください。Cost Explorer の有効化も含め、**前日までに済ませておく**のがおすすめです。
:::

IAM Identity Center の設定手順は、以前の記事で書いたのでそちらを参照してください。
- [AWS試験で習ったIAM、ユーザーの登録はIdentity Centerを使うべき理由](https://qiita.com/namatya/items/82c095a549cdcd99fdea)

### アカウントの準備

今回は、次の構成で試しました。

| アカウント | 用途 |
| --- | --- |
| 管理アカウント | Organizations、IAM Identity Center、AccountPool / IDC スタック |
| Hub アカウント | Data / Compute スタック |
| サンドボックス用アカウント × 2 | プールに登録して貸し出すアカウント |

![Organizations に追加した Hub アカウントとサンドボックス用アカウント](image/2-1.アカウント構成.png)

:::note alert
サンドボックス用には、**必ず新しく作った空のアカウント**を使ってください。プールに登録すると AWS Nuke が走り、中のリソースが削除されます。
:::

## 3. 実際に構築してみる

デプロイ方法は、CloudFormation コンソールから起動する方法と、GitHub のソースから `npm` でデプロイする方法の 2 つがあります。今回は CloudFormation コンソールから起動しました。使ったバージョンは v1.4.1 です。

:::note warn
公式の起動リンクは us-east-1 が既定になっています。東京リージョンにデプロイする場合は、コンソール右上のリージョンを切り替えてから作成してください。
:::

先に SAML アプリケーションを作り、その後 **AccountPool → IDC → Data → Compute** の順にデプロイします。

:::note warn
**スタックを作る直前に、コンソール右上のアカウントとリージョンを毎回確認してください。** 途中で管理アカウントから Hub アカウントに切り替えるので、間違えやすいです（私は間違えました）。
:::

### 3-0. SAML アプリケーションを作る（管理アカウント）

IAM Identity Center の「アプリケーション」から、カスタムアプリケーションを追加します。「セットアップしたいアプリケーションがある」と「SAML 2.0」を選びます。

![アプリケーションタイプの選択画面](image/x-x-xsamlapp..png)

次の画面のメタデータは、ファイルをアップロードせず、手入力を選びます。この時点では本物の値がまだないので、仮の値を入れておきます。

| 項目 | 仮の値 |
| --- | --- |
| Application ACS URL | `https://placeholder.example.com/saml2/idpresponse` |
| Application SAML audience | `urn:amazon:cognito:sp:placeholder` |

作成したら、アプリの詳細画面にある **IAM Identity Center SAML metadata URL** を控えます。Data スタックで使います。

### 3-1. AccountPool スタック（管理アカウント）

主なパラメータは次のとおりです。

| パラメータ | 設定値の例 | 説明 |
| --- | --- | --- |
| Namespace | `myisb` | 全スタックで同じ値にする。3〜8 文字の英数字 |
| Hub Account Id | `123456789012` | Data / Compute をデプロイする Hub アカウントの ID |
| Parent OU Id | `r-xxxx` | サンドボックス用の OU を作る親（ルートか OU の ID） |
| Account Pool OU Name | 空欄 | 空欄だと `<namespace>_InnovationSandboxAccountPool` になる |
| ISB Managed Regions | `us-east-1,ap-northeast-1` | 利用者に使わせるリージョン。**us-east-1 は必ず含める** |

![AccountPool スタックのパラメータ確認画面](image/3-1.AccountPool.png)

作成を始めると、スタックの一覧に `CREATE_IN_PROGRESS` と表示されます。「説明」の列でバージョンも確認できます。

![AccountPool スタックの作成中の画面](image/x-x.sandbox-pool.png)

### 3-2. IDC スタック（管理アカウント）

| パラメータ | 設定値の例 | 説明 |
| --- | --- | --- |
| Namespace | `myisb` | AccountPool と同じ値 |
| Org Management Account Id | `111111111111` | 管理アカウントの ID |
| Hub Account Id | `123456789012` | Hub アカウントの ID |
| Identity Store Id | `d-xxxxxxxxxx` | IAM Identity Center の「設定」→ ID ソースのタブにある |
| SSO Instance Arn | `arn:aws:sso:::instance/ssoins-xxxx` | 同じ「設定」ページの詳細にある |
| Admin / Manager / User Group Name | 空欄 | 空欄だと `myisb_IsbAdminsGroup` などの名前で作られる |

![IDC スタックのパラメータ確認画面](image/3-2.IDC.png)

完了すると、IAM Identity Center に先ほどの 3 つのグループが作られます。

### 3-3. Data スタック（Hub アカウント）

ここで **Hub アカウントに切り替えます**。

| パラメータ | 設定値の例 | 説明 |
| --- | --- | --- |
| Namespace | `myisb` | AccountPool と同じ値 |
| SAML Metadata URL | 3-0 で控えた URL | ダウンロードしたファイルではなく URL を入れる |
| AWS Access Portal URL | `https://d-xxxxxxxxxx.awsapps.com/start` | IAM Identity Center のダッシュボードに表示される URL |

![Data スタックのパラメータ入力画面](image/3-3.Data.png)

完了したら、「出力」タブの `CognitoAcsUrl` と `CognitoAudience` を控えます。3-0 で入れた仮の値を、後でこの値に差し替えます。

### 3-4. Compute スタック（Hub アカウント）

| パラメータ | 設定値の例 | 説明 |
| --- | --- | --- |
| Namespace | `myisb` | AccountPool と同じ値 |
| Org Management Account Id | `111111111111` | 管理アカウントの ID |
| IDC Account Id | `111111111111` | IAM Identity Center があるアカウントの ID（今回は管理アカウント） |
| Allow Listed IP Ranges | 既定値 | 既定では全 IPv4 を許可。絞るなら固定グローバル IP の CIDR を入れる |
| Accept Solution Terms of Use | `Accept` | 入力必須 |
| その他 | 既定値 | 独自ドメインを使わないなら、ドメイン関連は空欄 |

![Compute スタックのパラメータ入力画面（前半）](image/3-4.Compute1.png)

![Compute スタックのパラメータ入力画面（後半）](image/3-4.Compute2.png)

:::note info
パラメータには管理アカウントの ID を入れますが、**スタックを作る場所は Hub アカウント**です。
:::

---

:::note alert
**実際に操作したのはここまでです**

すみません。用意した Hub アカウントの Lambda 同時実行数の上限が足りず、記事の公開までに構築が間に合いませんでした。

**ここから先（3-5 〜 5 章）は、公式ドキュメントで調べた内容をまとめたもの**です。実際の画面や操作とは異なる場合があります。
:::

---

### 3-5. デプロイ後の設定

スタックができたら、IAM Identity Center 側で次の設定をします。

1. 事前に作った SAML アプリケーションに、属性のマッピングを設定する（Subject に `${user:email}`、形式は `emailAddress`）
2. SAML アプリケーションに、3 つのグループ（`_IsbAdminsGroup` / `_IsbManagersGroup` / `_IsbUsersGroup`）を割り当てる
3. 各グループにユーザーを追加する
4. スタックの出力値で、SAML アプリケーションの設定を更新する

| SAML アプリケーションの項目 | 入れる値 |
| --- | --- |
| Application ACS URL | Data スタックの `CognitoAcsUrl` |
| Application SAML audience | Data スタックの `CognitoAudience` |
| Application start URL | Compute スタックの `ResolvedUrl` |

:::note info
グループを SAML アプリに割り当てる画面では、3 つのグループが最初から一覧に出てきません。検索欄に Namespace（例: `myisb`）を入力すると見つかります。
:::

### 3-6. Web 画面にログインする

Web 画面の URL は、Hub アカウントの CloudFormation コンソールで **Compute スタックの「出力」タブ**にある `ResolvedUrl` です。

開くと Cognito のサインイン画面から IAM Identity Center にリダイレクトされ、ログインできます。

<!-- 画像: Web 画面のトップ -->
<!-- ![Webのトップ画面](image/3-6.トップ画面.png) -->

:::note warn
デプロイ直後は**メンテナンスモードが ON** になっていて、Admin しか使えません。Settings > General から OFF にしてください。
:::

### 3-7. アカウントをプールに登録する

1. サンドボックス用のアカウントを作り、Organizations に参加させる
2. Organizations のコンソールで、そのアカウントを `<NAMESPACE>_InnovationSandboxAccountPool` の下にある **Entry** OU に移動する
3. Web 画面の **Administration > Accounts** で **Add accounts** を選ぶ
4. Entry OU にいるアカウントが表示されるので、選んで **Register** → **Submit**

登録すると、最初の掃除（AWS Nuke）が走り、問題なければ「Available（貸し出し可能）」の状態になります。

:::note warn
掃除に失敗すると、アカウントは **Quarantine（隔離）** 状態になります。CloudTrail、Security Hub、GuardDuty など、Organizations と連携するサービスのリソースが原因になりやすいそうです。
その場合は CloudWatch Logs Insights の `AccountCleanupLogs` で失敗したリソースを調べ、AppConfig の AWS Nuke 設定に除外フィルタを追加してから **Retry cleanup** を実行します。
:::

<!-- TODO: 実際に Quarantine になったかどうか、なった場合の対処を書く -->

## 4. 中身を見てみる

### 4-1. リーステンプレートを作る（Manager）

利用者は「リーステンプレート」を選んでアカウントを借ります。テンプレートでは、主に次の項目を決められます。

| 項目 | 内容 |
| --- | --- |
| 承認の要否 | 申請に承認が必要か、即時に貸し出すか |
| 公開範囲 | Public（誰でも選べる） / Private |
| 権限セット | 利用者に渡す IAM Identity Center の権限セット（最大 20 個） |
| ブループリント | 貸し出し時に CloudFormation StackSet で環境を自動構築する |
| 最大予算 | これを超えたらリースを終了する |
| 予算のしきい値 | 金額ごとに「アラート送信」か「リースの凍結」を選ぶ |
| 最大期間 | 時間単位で指定。超えたらリースを終了する |
| 期間のしきい値 | 残り時間ごとに「アラート送信」か「リースの凍結」を選ぶ |

たとえば「予算 50 ドル、期間 1 週間、30 ドルでアラート、45 ドルで凍結、50 ドルで終了」のように段階を付けられます。

全体設定（Settings）の既定値は、最大予算 50 USD、最大期間 168 時間（1 週間）、1 人あたりの同時リース数 3 です。会社の福利厚生として使うなら、ちょうどいいくらいの初期値だと思います。

<!-- 画像: リーステンプレートの作成画面 -->
<!-- ![リーステンプレート](image/4-1.リーステンプレート.png) -->

:::note info
コストのチェックは 1 時間ごとです。リアルタイムに止まるわけではないので、しきい値は少し余裕を持たせて設定するのがよさそうです。
:::

### 4-2. リースを申請する（User）

User でログインし、テンプレートを選んで申請します。承認が必要なテンプレートだと、状態は **Pending Approval** になります。


### 4-3. 承認する（Manager）

Manager は **Approvals** ページで申請を確認し、**Actions** メニューから **Approve request(s)** か **Deny request(s)** を選びます。


### 4-4. 借りたアカウントにログインする（User）

承認されると、IAM Identity Center のアクセスポータルに、借りたアカウントが表示されます。Web 画面からも直接ログインできます。


### 4-5. 返却して、掃除されるのを確認する

リースを終了すると、アカウントは CleanUp 状態になり、AWS Nuke で中のリソースが削除されます。終わると Available に戻り、次の人に貸し出せるようになります。

<!-- TODO: 4-4 で作ったリソースが消えていることを確認した結果を書く -->

## 5. 調べて見えてきた穴

<!-- TODO: 実際に使って感じたことに書き換える。以下は公式ドキュメントから読み取れる注意点 -->

- **ソリューション自体にお金がかかる**: 公式の試算（us-east-1）では、アカウント 50 個・月 30 リースの小規模構成で約 36 ドル/月、300 アカウントの中規模構成で約 65 ドル/月です。この中にサンドボックスで使った分は含まれません
- **コストのチェックが 1 時間ごと**: 短時間で大きくお金を使うリソース（大きい GPU インスタンスなど）を立てると、しきい値を超えてから止まるまでに時差があります
- **予算を超えない保証はない**: Compute スタックで同意する利用規約に、予算の上限を超えないことも、リソースを必ず全部消せることも保証しないと書かれています。消し残りの料金は自分の負担です
- **アカウントは自分で用意する**: プールに入れるアカウントは、事前に作って Organizations に参加させる必要があります
- **前提条件が多い**: Organizations、IAM Identity Center、SES の本番アクセス、Lambda のクォータなど、「ちょっと試す」には準備が重いです
- **掃除しきれないリソースがある**: Organizations と連携するサービスのリソースで掃除が失敗し、隔離されることがあります

### ちなみに：個人で使う場合

「会社がダメなら、個人で 5 アカウントくらいを回すのはどうか」も考えてみました。

結論から言うと、**個人で使うには固定費が高い**です。

公式の試算で一番小さい構成（50 アカウント）でも約 36 ドル/月です。5 アカウントに減らしても、費用の大半は使った量に関係なくかかる固定費なので、あまり下がりません。

| 項目 | 個人 5 アカウントでの目安（月額） | 性質 |
| --- | --- | --- |
| AWS WAF | 約 10〜11 ドル | 固定（Web ACL とルールの月額） |
| Cost Explorer API | 約 7.2 ドル | ほぼ固定（1 時間ごとの呼び出し × 0.01 ドル） |
| KMS | 約 4〜5 ドル | 固定（キー 1 本あたり月 1 ドル） |
| CodeBuild（アカウントの掃除） | 約 1〜2 ドル | リース数に比例 |
| Lambda・DynamoDB・API Gateway など | 約 1〜3 ドル | ほぼ従量 |
| **合計** | **約 23〜28 ドル（約 4,000 円）** | |

<!-- TODO: 実際の請求額（Cost Explorer の Hub アカウント分）が出たら差し替える -->

:::note info
上の内訳は、公式の中規模構成の内訳をもとに私が見積もったものです（1 ドル 150 円で換算）。サンドボックスの中で使った分は含みません。
:::

月 4,000 円あれば、サンドボックスの中で EC2 や RDS をそれなりに触れてしまいます。見張り番のほうが高くつくのは本末転倒なので、個人なら次の組み合わせで十分だと思います。

- **AWS Budgets の予算アクション**: 予算を超えたら、SCP や IAM ポリシーを自動で付けて操作を止める（アクション付きの予算は 2 つまで無料）
- **Organizations の SCP**: 使えるリージョンやサービスを絞る
- **aws-nuke を手動で実行**: 使い終わったらアカウントの中身を消す

Innovation Sandbox on AWS は、**何十人にも貸し出す規模の規模で元が取れる仕組み**だと感じました。

## 6. ハマったところ

すんなりとは構築できず、CloudFormation のエラーで止まりました。特にハマった 2 つを紹介します。

| どこで | エラーの目印 | 原因 |
| --- | --- | --- |
| Data | `Non-ok status code 400 returned by metadata source` | SAML Metadata URL の間違い |
| Compute | `ssm:GetParameter` の権限エラー | スタックを作るアカウントの間違い |

### 6-1. 【Data】SAML Metadata URL を間違えた

```
Non-ok status code 400 returned by metadata source
```

SAML アプリケーションの詳細画面には似た URL がいくつも並んでいて、別の URL を入れるとこのエラーになります。

- 正しいのは **IAM Identity Center SAML metadata URL**
- URL に `/saml/assertion/` が含まれていたら、メタデータの URL ではない
- AWS アクセスポータルの URL や ACS URL とも別物

### 6-2. 【Compute】管理アカウントにスタックを作ってしまった

`ISB-ParseJsonConfiguration...` というリソースが、`ssm:GetParameter` の権限エラーで失敗しました。

権限エラーなので IAM ポリシーを足したくなりますが、原因は別でした。エラー文に出てくる 2 つのアカウント ID を見比べると、**管理アカウントから Hub アカウントのパラメータを読もうとしていました**。本来は、Hub アカウントから管理アカウントを読む向きです。

Compute のパラメータには管理アカウントの ID を入力するので、つられて管理アカウントで作業してしまいがちです。権限は足さず、正しいアカウントで作り直します。

## まとめ

- Innovation Sandbox on AWS は、予算と期間を決めて AWS アカウントを貸し出し、返却後に自動で掃除してくれる仕組み
- 予算・期間のしきい値で「通知」「凍結」「終了」を自動化でき、クラウド破産の不安はかなり減る
- 構築でハマりやすいのは、SAML Metadata URL の入力と、スタックを作るアカウント
- 一方で、構築の前提条件が多く、運用には Admin と Manager の役割を担う人が必要

「会社の金で AWS を使いたい」を実現するための道具としては、かなり良い線をいっていると思います。あとは、これを福利厚生として通すための社内の説得ですね。

## 参考

- [Innovation Sandbox on AWS（AWS ソリューションライブラリ）](https://aws.amazon.com/jp/solutions/implementations/innovation-sandbox-on-aws/)
- [Innovation Sandbox on AWS 実装ガイド](https://docs.aws.amazon.com/solutions/latest/innovation-sandbox-on-aws/solution-overview.html)
- [aws-solutions/innovation-sandbox-on-aws（GitHub）](https://github.com/aws-solutions/innovation-sandbox-on-aws)

---

## 公開前チェックリスト（公開時は削除）

- [ ] 残りの画像（Web 画面、リーステンプレート、申請、承認）を `image/` に置いてリンクを有効にした（アカウント ID・メールアドレス・URL はマスクした）
- [ ] コスト試算が最新か確認した
- [ ] 機密情報（社名・顧客名・APIキー・社内URL・個人情報）が含まれていない
- [ ] 所属企業の情報公開ルール（副業・ブログ規定）に違反していない
- [ ] 参考リンクの引用元・ライセンスを確認した
- [ ] `private: false` に変更して公開する
