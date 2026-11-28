# AWS Organizations で開発・本番アカウントを作成する手順

IAM Identity Center で開発用と本番用の 2 アカウントにログインできるようにするため、先に AWS Organizations で組織を作り、その中に開発アカウントと本番アカウントを用意します。Identity Center の設定は、この手順のあとに [aws-cdk-manual.md の「3-2. Identity Center の設定」](aws-cdk-manual.md) で行います。

## 0. 完成形

```text
組織（Organization）
└── Root
    ├── 管理アカウント（今ログインしているアカウント。Identity Center もここで有効化）
    ├── OU: Dev
    │   └── 開発アカウント（例: myapp-dev）
    └── OU: Prod
        └── 本番アカウント（例: myapp-prod）
```

- **管理アカウント**: 組織を作成したアカウントです。請求の取りまとめと、組織・Identity Center の管理に使います。アプリのリソースは置きません。
- **メンバーアカウント**: 組織に属するアカウントです。開発用と本番用をそれぞれ用意します。
- **OU（組織単位）**: アカウントを入れるフォルダのようなものです。必須ではありませんが、あとで開発と本番に別々のポリシーをかけやすくなります。

## 1. 事前に決めておくこと

| 項目 | 例 | 注意点 |
| --- | --- | --- |
| 管理アカウント | 既存のアカウント | 組織を作成したアカウントが管理アカウントになり、あとから変更できません。 |
| 開発アカウントのメールアドレス | `aws-dev@example.com` | ほかの AWS アカウントで使っていないアドレスが必要です。このアドレスがルートユーザーのサインイン ID になります。 |
| 本番アカウントのメールアドレス | `aws-prod@example.com` | 同上です。 |
| アカウント名 | `myapp-dev` / `myapp-prod` | コンソールやアクセスポータルに表示される名前です。 |
| Identity Center のリージョン | `ap-northeast-1` | Identity Center を有効化したあとはリージョンを変更できません。 |

:::note info
メールアドレスは、メーリングリストや共有メールボックスにすると、担当者が替わっても受信できます。Gmail など `+` エイリアスに対応したメールなら、`yourname+aws-dev@gmail.com` のように 1 つの受信箱で分けることもできます。
:::

## 2. 組織を作成する

管理アカウントで AWS マネジメントコンソールにサインインします。必要な権限は `organizations:CreateOrganization` と `iam:CreateServiceLinkedRole` です。管理者権限があれば足ります。

1. AWS Organizations のコンソールを開きます。
2. **組織を作成する（Create an organization）** を選びます。
   - 「すべての機能（All features）」が有効な組織が作成されます。これが既定です。
   - 「一括請求機能のみ（consolidated billing features）」は選ばないでください。Identity Center で組織全体のアカウントを管理するには、すべての機能が必要です。
   - 間違えて作成した場合は、**設定（Settings）** の **組織を削除（Delete organization）** で削除してやり直せます。
3. **AWS アカウント** ページが表示され、Root の下に管理アカウントだけがあることを確認します。

:::note warn
管理アカウントのメールアドレス宛てに確認メールが届くことがあります。24 時間以内に確認してください。確認前でもアカウントは作成できますが、既存アカウントの招待はできません。
:::

組織を作ると、SCP（サービスコントロールポリシー）が有効になり、既定の SCP が Root に付与されます。このポリシーは、メンバーアカウントが勝手に組織を抜けたり、自分自身を閉鎖したりすることを防ぎます。付けたままにしておくことが推奨されています。

## 3. OU を作成する（任意）

1. **AWS アカウント** ページで **Root** にチェックを入れます。
2. **アクション** → 組織単位の **新規作成** を選びます。
3. 名前に `Dev` と入力して作成します。
4. 同じ手順で `Prod` を作成します。

## 4. 開発アカウントと本番アカウントを作成する

まず開発アカウントを作成します。

1. **AWS アカウント** ページで **AWS アカウントを追加（Add an AWS account）** を選びます。
2. **AWS アカウントを作成（Create an AWS account）** が選ばれていることを確認します。これが既定です。
3. 次の項目を入力します。
   - **AWS アカウント名**: `myapp-dev`
   - **アカウント所有者の E メールアドレス**: `aws-dev@example.com`
   - **IAM ロール名**: 空欄のままにします。既定の `OrganizationAccountAccessRole` が作成されます。全アカウントで同じ名前にしておくことが推奨されています。
   - **タグ**: 任意です（例: `Env=dev`）。
4. **AWS アカウントを作成（Create AWS account）** を選びます。

続けて、同じ手順で本番アカウントを作成します。アカウント名は `myapp-prod`、メールアドレスは `aws-prod@example.com` にします。

:::note info
作成には数分かかることがあります。「organization is still initializing」と表示された場合は、1 時間ほど待ってから再試行してください。
:::

新しいアカウントには、次のものが自動で設定されます。

- IAM ロール `OrganizationAccountAccessRole`: 管理アカウントから管理者としてアクセスするためのロールです。
- サービスリンクロール `AWSServiceRoleForOrganizations`
- 連絡先情報と言語設定: 管理アカウントの設定がコピーされます。
- 請求: 管理アカウントにまとめて請求されます。

## 5. アカウントを OU へ移動する（3 を行った場合）

新しいアカウントは Root の直下に作成されます。

1. **AWS アカウント** ページで `myapp-dev` にチェックを入れます。
2. **アクション** → **移動** を選び、移動先に `Dev` を選びます。
3. 同じ手順で `myapp-prod` を `Prod` へ移動します。

## 6. 作成したアカウントのルートユーザーを保護する

組織内で作成したアカウントのルートユーザーには、パスワードが設定されていません。普段はルートユーザーを使いませんが、乗っ取りを防ぐためにパスワードと MFA を設定しておきます。

1. [AWS サインインページ](https://console.aws.amazon.com/) で **ルートユーザー** を選び、作成したアカウントのメールアドレスを入力します。
2. **パスワードをお忘れですか？** を選び、届いたメールからパスワードを設定します。
3. ルートユーザーでサインインし、**セキュリティ認証情報** から MFA を設定します。
4. サインアウトし、以後はルートユーザーを使わないようにします。

開発アカウントと本番アカウントの両方で行ってください。

## 7. 確認

管理アカウントの **AWS アカウント** ページで、次の状態になっていれば完了です。

| アカウント | OU | 状態 |
| --- | --- | --- |
| 管理アカウント | Root | 管理アカウント |
| `myapp-dev` | Dev | アクティブ |
| `myapp-prod` | Prod | アクティブ |

アカウント ID は、Identity Center の設定や `cdk bootstrap aws://ACCOUNT_ID/REGION` で使うため、控えておきます。

## 8. 次の手順: Identity Center の設定

管理アカウントで IAM Identity Center を有効化し、グループ・ユーザー・許可セットを作成して、開発アカウントと本番アカウントに割り当てます。手順は [aws-cdk-manual.md の「3-2. Identity Center の設定」](aws-cdk-manual.md) を参照してください。

## 補足: 既存のアカウントを組織に入れる場合

開発用や本番用のアカウントがすでにある場合は、新しく作る代わりに招待して組織に入れられます。

- 招待を送れるのは管理アカウントだけです。管理アカウントのメールアドレスを確認済みである必要があります。
- 招待された側のアカウントで承認が必要です。15 日以内に承認しないと招待は期限切れになります。
- 1 つのアカウントが属せる組織は 1 つだけです。
- 参加後は、そのアカウントの料金も管理アカウントに請求されます。必要な請求履歴は、参加前にエクスポートしておいてください。
- 招待したアカウントには `OrganizationAccountAccessRole` が自動作成されません。管理アカウントからアクセスしたい場合は、手動で作成します。

## 参考

- [組織の作成（AWS Organizations ユーザーガイド）](https://docs.aws.amazon.com/ja_jp/organizations/latest/userguide/orgs_manage_org_create.html)
- [組織内でのメンバーアカウントの作成](https://docs.aws.amazon.com/ja_jp/organizations/latest/userguide/orgs_manage_accounts_create.html)
- [既存アカウントの組織への招待](https://docs.aws.amazon.com/ja_jp/organizations/latest/userguide/orgs_manage_accounts_invites.html)
- [IAM Identity Center の前提条件と考慮事項](https://docs.aws.amazon.com/ja_jp/singlesignon/latest/userguide/get-started-prereqs-considerations.html)
