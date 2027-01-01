---
title: AWS Emulator で SQS → Lambda → DynamoDB をローカルテストしてみた
tags:
  - AWS
  - SQS
  - DynamoDB
  - LocalStack
  - Jest
private: true
updated_at: ''
id: null
organization_url_name: null
slide: false
ignorePublish: false
---
<!-- 上記のfront matterは Qiita CLI 用。Web エディタに貼る場合は削除し、タイトルとタグはフォームで入力する -->

## はじめに

この前の AWS re:Invent で、AWS 公式のローカルエミュレーター「AWS Emulator」が出てきました。LocalStack の代わりに使えるのではと言われているので、SQS の注文処理を題材に試した結果をまとめます。

- 対象読者: SQS や Lambda のテストを、AWS にデプロイせずに手元で回したい人
- この記事で分かること: AWS Emulator で確認できたことと、実行にかかった時間

## 結論（先に要点）

- 条件付き書き込み、再配信の判定、3 回失敗したら DLQ へ移る動きまで、テスト 17 件がすべて通った
- 実際の AWS だと DLQ の確認に 10 分弱かかっていたのが、手元で約 80 秒になった（うち約 60 秒はスケジュール待ち）
- 追加料金、アカウント登録、認証トークンはいらない
- ただし IAM の権限や Lambda 上での実行は確認できないので、そこは dev 環境で確かめる

## 環境

| 項目 | バージョン |
| --- | --- |
| OS / CPU | macOS 27.2.1 / arm64 |
| AWS Emulator | 1.0.1425 |
| Docker | 28.3.2 |
| Node.js | 24.21.0 |
| AWS SDK for JavaScript | 3.1151.0（client-scheduler、client-iam は 3.1198.0） |
| テスト | Jest |

## 試したこと

注文を受け取る Lambda（SQS → Lambda → DynamoDB、失敗は DLQ）を、エミュレーターにつないで確かめました。

```bash
./test/aws-emulator/emulator.sh start
cd cdk-app
npm run test:emulator
```

:::note warn
`emulator.sh run` を通さずに実行したり、接続先がローカル以外だったりすると、テストは 1 件も走らずに止まるようにしています。実際の AWS を誤って触らないためです。
:::

## 実際に動かした結果

17 件成功、0 件失敗でした（約 80 秒）。期待結果とエミュレーターの挙動に差はありませんでした。

| 確認したこと | 件数 | 結果 |
| --- | --- | --- |
| 新規の注文が保存される | 1 | OK |
| 同じ注文の重複を弾き、再配信は成功扱いにする | 3 | OK |
| 形式が違う本文（JSON でない、項目不足、型違いなど）を失敗にする | 7 | OK |
| 正常と失敗が混ざったバッチで、失敗分だけを返す | 1 | OK |
| 一時的なエラーの後、再処理で保存される | 1 | OK |
| キュー経由で処理され、3 回失敗したメッセージは DLQ に移る | 3 | OK |
| EventBridge Scheduler が送った注文が保存される | 1 | OK |

わざとハンドラーを壊すと、対応するテストがちゃんと落ちることも確かめました。

LocalStack でも同じテストを動かせるようにしています（`npm run test:localstack`）。

| | AWS Emulator | LocalStack |
| --- | --- | --- |
| 結果 | 17 件成功 | （実行後に記入） |
| 時間 | 約 80 秒 | （実行後に記入） |
| 必要なもの | Docker | Docker、認証トークン |

## メリット・デメリット

| | 内容 |
| --- | --- |
| メリット | 無料で、AWS にデプロイせずに SQS と DynamoDB の動きを確かめられる |
| デメリット | IAM の権限、Lambda の実行環境、アラームは確認できない。初期の状態に戻す処理は苦手 |

## まとめ

- LocalStack でできなかったことは、AWS Emulator でだいたいカバーできそう
- 単体テストよりも、CI で一連の処理が想定どおり動くかを確かめる使い方が向いている
- 次は LocalStack 版の結果と比べてみたい

---

## 公開前チェックリスト（公開時は削除）

- [ ] タイトルにキーワードが入っている
- [ ] タグを適切に設定した（最大5個）
- [ ] 環境・バージョンを明記した
- [ ] コードを実際に動かして確認した
- [ ] 機密情報（社名・顧客名・APIキー・社内URL・個人情報）が含まれていない
- [ ] 所属企業の情報公開ルール（副業・ブログ規定）に違反していない
- [ ] 参考リンクの引用元・ライセンスを確認した
- [ ] 誤字脱字・リンク切れを確認した
- [ ] `private: false` に変更して公開する
