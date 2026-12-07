---
title: AWS試験で習ったIAM、ユーザーの登録はIdentity Centerを使うべき理由
tags:
  - AWS
  - AWS初心者
  - SSO
  - IAMIdentityCenter
  - セキュリティ
private: true
updated_at: ''
id: null
organization_url_name: null
slide: false
ignorePublish: false
---
<!-- 上記のfront matterは Qiita CLI 用。Web エディタに貼る場合は削除し、タイトルとタグはフォームで入力する -->

<!-- 導入：問いかけで始めて、今日のテーマを一言で -->

AWSの試験でIAMは勉強したけど、「IAM Identity Center」ってさらっと流されて終わっちゃいませんでしたか？
IAMと何が違うの？　一緒に使っていいものなの？　私自身、ずっとモヤモヤしていました。

今回は、**IAMとIAM Identity Centerの違い**と、**実際にIdentity Centerを設定する手順**について話していきます。

## ごあいさつ

どうも、nama茶と申します。この記事は、システムアドベントカレンダー12日目の記事です。

私自身、個人の開発でAWSを触ることはあるのですが、業務で携わったことは少ししかありません。少しでも大規模案件向けにAWSの勉強をしようと思い、今回はIdentity Centerの設定手順を書いていきます。

こんな方に向けて書いています。

- 今IAMユーザーで管理をしていて、特に変更する予定がない方
- IAMとIAM Identity Centerの違いがよく分からない方
- 前提知識: AWSはある程度知っている方

## 今日話すこと

今日の内容は、大きく3つです。

1. そもそもIAMとIAM Identity Centerって何が違うの？
2. IAM Identity Centerを実際に設定してみる
3. ちゃんとログインできたか動作確認する

最後に、結論として「じゃあ結局どっちを使えばいいの？」をまとめます。

それでは、いってみましょう。

## 1. そもそもIAMと、IAM Identity Centerって何が違うの

IAMの詳しい説明は省きますが、ざっくり言うと「AWSで、誰が何をしてよいかを管理する仕組み」です。元々AWSにログインするユーザーにIAMを配布している時期がありましたが、昨今はセキュリティの設定のためにサービスにIAMを設定したりして、そのサービスからのみアクセスを許容する。みたいな設定ができます

IAM Identity Center は、IAMより後から登場した、複数のAWSアカウントへのログインをまとめて管理するためのサービスです。もとは「AWS Single Sign-On（AWS SSO）」という名前で、2022年に今の名前へ変わりました。
IAMユーザーを置き換えるものではなく、裏側では、各アカウントにIAMロールが自動で作られ、ユーザーはそのロールを使ってログインします。
つまり「IAMの上に乗った、人のログインを管理する仕組み」です。

| 項目 | IAM（IAMユーザー） | IAM Identity Center |
| --- | --- | --- |
| 管理する範囲 | 1つのAWSアカウントの中だけ | Organizations配下の複数アカウントをまとめて管理 |
| ユーザーの作成場所 | アカウントごとにIAMユーザーを作る | Identity Centerに一度作れば、複数アカウントで使える |
| ログイン方法 | アカウントごとに、IDとパスワードでログイン | AWSアクセスポータルから、1回のログインで各アカウントへ |
| 権限の定義 | IAMポリシーをユーザーやグループに付ける | 許可セット（Permission Set）をアカウントに割り当てる |
| 認証情報 | 長期のアクセスキー（漏えいリスクが高い） | 一時的な認証情報（自動で期限切れになる） |
| CLIの設定 | `aws configure` でアクセスキーを登録 | `aws configure sso` / `aws sso login` |
| 外部IdPとの連携（SSO） | 1アカウントずつ個別に設定（SAMLフェデレーション） | Entra ID、Okta、Google Workspaceなどと一元的に連携 |
| 退職者・異動者の対応 | アカウントごとにユーザーを削除する | 1か所で無効にすれば、全アカウントに反映 |
| 主な用途 | ロール、サービス間の権限、例外的な用途 | 人がAWSにログインするときの標準の方法 |

## 2. IAM Identity Center を設定してみる

:::note warn
IAM Identity Center は、AWS Organizations の組織で使う前提の仕組みです。ただし、組織は個人でも無料で作れます。

会社で自由に試せる AWS 環境を用意しているところは少ないと思います。弊社でも、勝手に権限を付与されないよう、IAM を変更できる権限は一部のメンバーにしかありません。

そのため、この手順は自分で AWS アカウントを契約して試すのがおすすめです。
AWS アカウントの作成は公式の手順を参照してください。作成したあとに最初にやることはこちらのクラスメソッドさんの記事がオススメです。

[AWSアカウントセットアップガイド 〜アカウント作成から最低限やるべき設定までやってみた〜](https://dev.classmethod.jp/articles/aws-account-setup-guide-2024-05/#%25E3%2581%259D%25E3%2582%2582%25E3%2581%259D%25E3%2582%2582%25E3%2581%25AA%25E3%2581%259C%25E3%2582%2584%25E3%2582%258B%25E3%2581%25B9%25E3%2581%258D%25E3%2581%2593%25E3%2581%25A8%25E3%2581%258C%25E3%2581%2582%25E3%2582%258B%25E3%2581%25AE%25E3%2581%258B%25EF%25BC%259F)
:::

### 0. 完成形

最終的に、次の構成を作ります。

```text
組織（Organization）
└── Root
    ├── 管理アカウント（最初に作ったアカウント。Identity Center もここで有効化）
    ├── OU: Dev
    │   └── 開発アカウント（例: myapp-dev）
    └── OU: Prod
        └── 本番アカウント（例: myapp-prod）
```

人（ユーザー）の管理は管理アカウントの Identity Center に集約し、開発・本番の各アカウントにはそこからログインします。

### 1. AWS Organizations で開発・本番アカウントを用意する

Identity Center で複数のアカウントを管理するには、開発用と本番用のアカウントが同じ AWS Organizations に属している必要があります。

個人で試すだけなら、管理アカウントでいきなり設定を始めても構いません。ただ、サービスごとにアカウントを分けておくと、どのサービスにいくらかかっているかが分かりやすくなり、あとの予算管理が楽になります。

組織の作成とアカウントの追加の手順は、こちらを参照してください。

[AWS Organizations を有効化しメンバーアカウントを新規作成するまでの全体の流れを把握してみる](https://dev.classmethod.jp/articles/overview-introduction-to-organizations-enabled-configuration-procedure/)

### 2. Identity Center を設定する（管理者が行う）

:::note info
ここは管理者が一度だけ行う作業です。
:::

AWS マネジメントコンソールで、管理アカウント（Organizations の管理アカウント）にサインインして設定します。

<!-- TODO 【✓】画像かコンソールの内容を貼る -->
log/Qiita_draft/AWSマルチアカウント管理の進め/image/2-1. Identity Center を有効化する 画像.png

#### 2-1. Identity Center を有効化する

デプロイに使うリージョンで IAM Identity Center を有効にします。リージョンはあとから変更できないため、先に決めておいてください。私は `ap-northeast-1`（東京）にしました。

#### 2-2. グループを作成する

役割ごとにグループを作ります。例: `Developers`（開発者）、`ProdDeployers`（本番デプロイ担当）。

<!-- TODO 画像かコンソールの内容を貼る -->

#### 2-3. ユーザーを作成する

ユーザーを作成し、グループに追加します。登録したメールアドレスに招待メールが届きます。

<!-- TODO 画像かコンソールの内容を貼る -->

#### 2-4. 許可セットを作成する

許可セットは、権限のひな形です。例: `DevAdmin`（開発用に広い権限）、`ProdDeploy`（本番用に必要最小限の権限）。

<!-- TODO 画像かコンソールの内容を貼る -->

#### 2-5. アカウントに割り当てる

「どのグループに、どのアカウントで、どの許可セットを与えるか」を設定します。

<!-- TODO 画像かコンソールの内容を貼る -->

| グループ | 開発アカウント | 本番アカウント |
| --- | --- | --- |
| `Developers` | `DevAdmin` | 割り当てなし（アクセス不可） |
| `ProdDeployers` | `DevAdmin` | `ProdDeploy` |

開発環境では自由に試せるようにしつつ、本番環境は限られたグループだけが操作できるようにするイメージです。権限は最初から絞りすぎず、まず動かしてから狭めていく進め方でも構いません。

許可セットを割り当てると、各アカウントに `AWSReservedSSO_<許可セット名>_...` という IAM ロールが自動で作られます。

### 3. マネジメントコンソールにサインインする（利用者が行う）

:::note info
ここからは、利用者がそれぞれ行う作業です。
:::

Identity Center の設定が終わると、自分専用の権限で AWS の環境にアクセスできるようになります。コンソールには、AWS アクセスポータル経由で入ります。

1. ブラウザーでアクセスポータルの URL（`https://d-xxxxxxxxxx.awsapps.com/start`）を開く
   - URL は招待メールに記載されています。分からない場合は管理者に確認してください
2. Identity Center のユーザー名とパスワード（設定していれば MFA も）でサインインする
3. 「アカウント」タブに、アクセスできるアカウントが一覧表示される
4. 対象アカウントを展開し、許可セット名（例: `DevAdmin`）をクリックする
5. マネジメントコンソールが開く

<!-- TODO 画像かコンソールの内容を貼る -->

### 4. CLI からログインする（利用者が行う）

マネジメントコンソールだけでなく、ターミナルからも AWS CLI で操作できます。

#### 4-1. プロファイルを登録する

AWS CLI にプロファイルを登録します。開発用と本番用で、それぞれ 1 つずつ作成します。

```bash
aws configure sso
```

対話形式で次の項目を聞かれます。

| 項目 | 入力する内容 |
| --- | --- |
| `SSO session name` | セッションの名前。自由に決めてよい（例: `my-sso`）。2 つ目のプロファイルでは同じ名前を再利用できる |
| `SSO start URL` | アクセスポータルの URL（例: `https://d-xxxxxxxxxx.awsapps.com/start`）。招待メールに記載されているか、管理者に確認する |
| `SSO region` | Identity Center を有効にしたリージョン |
| `SSO registration scopes` | 通常は `sso:account:access` |
| `CLI default client Region` | デプロイ先のリージョン（例: `ap-northeast-1`） |
| `CLI profile name` | プロファイル名（例: `dev`、`prod`） |

途中でブラウザーが開くので認可すると、アクセスできるアカウントと許可セットの一覧が表示されます。使うものを選んでください。

<!-- TODO 画像かコンソールの内容を貼る -->
```
 % aws configure sso

SSO session name (Recommended): dev-access
SSO start URL [None]: https://d-xxxxxxx.awsapps.com/start
SSO region [None]: ap-northeast-1
SSO registration scopes [sso:account:access]: sso:account:access

https://oidc.ap-northeast-1.amazonaws.com/authorize?response_type=code&client_id=_xxxx&redirect_uri=yyyy&state=zzzz&code_challenge_method=aaa&scopes=bbb&code_challenge
```
設定は `~/.aws/config` に保存されます。

#### 4-2. ログインする

```bash
aws sso login --profile dev-access
```

ログインは SSO セッション単位で 1 回行えば、同じセッションを使うプロファイルすべてに有効です。一時的な認証情報は期限が切れるので、失効したら同じコマンドで再ログインします。

#### 4-3. プロファイルを省略する場合

`--profile` を省略すると、`default` プロファイルが使われます。

```bash
aws sso login
```

:::note alert
複数アカウントを扱う場合は、`default` に頼らないでください。本番アカウントを誤って操作するのを防ぐため、毎回 `--profile` を明示するか、環境変数 `AWS_PROFILE` を設定して使います。

```bash
export AWS_PROFILE=dev
```

## 3. 動作確認

これで、自分のコンソールから AWS を操作できるようになりました。

### 認証先アカウントを確認する

デプロイ先を取り違えないよう、作業前に必ず確認します。作業手順書に入れておくのがおすすめです。

```bash
aws sts get-caller-identity --profile dev
aws sts get-caller-identity --profile prod
```

```json
{
    "UserId": "AROAXXXXXXXXXXXXXXXXX:your-name",
    "Account": "123456789012",
    "Arn": "arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_DevAdmin_xxxxxxxxxxxx/your-name"
}
```

- `Account` が、意図したアカウント ID になっていることを確認します
- `Arn` が `AWSReservedSSO_<許可セット名>_...` になっていれば、Identity Center の許可セット経由でログインできています

<!-- TODO 画像かコンソールの内容を貼る -->

### AWS の中を見てみる

どれも読み取り専用のコマンドで、リソースは作りません。

| コマンド | 確認できること |
| --- | --- |
| `aws configure list --profile dev` | 使っているプロファイル・リージョン |
| `aws iam list-account-aliases --profile dev` | アカウントの別名 |
| `aws s3 ls --profile dev` | S3 バケットの一覧 |

まっさらなアカウントでは空の結果になりますが、エラーにならなければ AWS 環境に入れています。

## 結論

今日の話をまとめると、**人がAWSにログインするなら、IAMユーザーではなくIdentity Centerを使おう**、ということです。

- 組織でのログイン管理が1か所にまとまり、退職者・異動者の対応も楽になる
- SSOに対応しており、社内の認証基盤（IdP）たとえば、oneloginと連携してログインを一元管理できる
- 一時的な認証情報なので、アクセスキー漏えいのリスクも減らせる

IAMがいらなくなるわけではなく、サービス間の権限などは引き続きIAMロールの出番です。「人のログインはIdentity Center、サービスの権限はIAM」と使い分けるのがおすすめです。
今からAWSを利用するなら、積極的にIdentity Centerへの移行を進めていきましょう。

## 次に試してみたいこと

企業で使う場合、AWSControlCenter利用するという手段もあります。
先ほど話した、Organizationがidentity centerの設定を一つのサービスで全部やってくれます。
一方で、まとめて利用する分、使い勝手がちがうようなので、こちらは比較した結果をまただしたい。

## 参考

- [AWS Organizations を有効化しメンバーアカウントを新規作成するまでの全体の流れを把握してみる](https://dev.classmethod.jp/articles/overview-introduction-to-organizations-enabled-configuration-procedure/)
- [AWSアカウントセットアップガイド 〜アカウント作成から最低限やるべき設定までやってみた〜](https://dev.classmethod.jp/articles/aws-account-setup-guide-2024-05/#%25E3%2581%259D%25E3%2582%2582%25E3%2581%259D%25E3%2582%2582%25E3%2581%25AA%25E3%2581%259C%25E3%2582%2584%25E3%2582%258B%25E3%2581%25B9%25E3%2581%258D%25E3%2581%2593%25E3%2581%25A8%25E3%2581%258C%25E3%2581%2582%25E3%2582%258B%25E3%2581%25AE%25E3%2581%258B%25EF%25BC%259F)
- [AWS IAM アイデンティティセンターの機能](https://aws.amazon.com/jp/iam/identity-center/features/)

---

## 公開前チェックリスト（公開時は削除）

- [ ] タイトルにキーワードが入っている
- [ ] タグを適切に設定した（最大5個）
- [ ] コードを実際に動かして確認した
- [ ] 機密情報（社名・顧客名・APIキー・社内URL・個人情報）が含まれていない
- [ ] 所属企業の情報公開ルール（副業・ブログ規定）に違反していない
- [ ] 参考リンクの引用元・ライセンスを確認した
- [ ] 誤字脱字・リンク切れを確認した