# ADR-0003: ingest キューのイベント契約を JSON Schema v1 で定め、eventId を冪等キーにする

| 項目 | 内容 |
| --- | --- |
| ステータス | Proposed |
| 決定日 | 未定（承認時に記入） |
| 起票日 | 2026-12-29 |
| 起票者 | （要記入） |
| 意思決定者 | （要記入） |
| 関係者 | （要記入） |
| 関連ADR | [ADR-0001: システム間連携の境界にAmazon SQSを採用する](adr-0001-システム間連携の境界にSQSを採用する.md)、[ADR-0002: ローカルの結合テストに AWS Emulator を採用する](adr-0002-ローカルの結合テストにAWS-Emulatorを採用する.md) |
| 関連チケット/資料 | [スキーマ](../../cdk-app/contracts/order-created.v1.schema.json)、[テスト仕様書](../Qiita_draft/04_AWSエミュレーターつかってみた/aws-emulator-テスト仕様書.md) |

## 1. コンテキスト（背景・課題）

- 背景:
  - ADR-0001 で、Producer と Consumer（Lambda → DynamoDB）の間に SQS を置いた。
  - SQS は本文をただの文字列として運び、中身を検証しない。
  - 定期的に注文を送る Producer として、EventBridge Scheduler を追加する。これで Producer が 2 つ以上になる。
- 課題:
  - 本文の形（`{orderId: string, amount: number}`）は、Consumer の `parseOrder` の `if` 文にしか書かれていない。Producer 側からは見えない。
  - 形を変えるときのルールがない。Producer と Consumer を別々にデプロイすると、どちらかが壊れるおそれがある。
  - 冪等性を SQS の `messageId` で判定している。Producer が同じ注文を送り直すと `messageId` が新しくなるため、正しい送り直しが「重複注文」になり、DLQ に入る。
  - ADR-0001 の Negative に「相関IDとログ設計が必要」とあるが、本文に追跡用の項目がない。
- 前提・制約:
  - 本番で旧形式を送っている Producer はまだない。
  - Consumer は TypeScript。Scheduler の Input は CDK で書く JSON で、実行時に変えられるのは `<aws.scheduler.*>` の値だけ。
  - Scheduler の `<aws.scheduler.execution-id>` は「試行ごとに振られる ID」と説明されている（[公式](https://docs.aws.amazon.com/scheduler/latest/UserGuide/managing-schedule-context-attributes.html)）。再試行で変わる可能性がある。

## 2. 決定ドライバー（判断基準）

重要度の高い順に並べる。

1. 正しさ: 形の誤りを、受け取った時点で確実に見つけられること
2. 冪等性: 送り直しや再試行で、同じ注文が二重に処理されないこと
3. 独立した変更: Producer と Consumer を別々に変更、デプロイできること
4. 調査のしやすさ: DLQ やログから、どのイベントがどこで失敗したかを追えること
5. 手間: 導入と保守の作業が少ないこと

## 3. 検討した選択肢

### 選択肢A: JSON Schema（2020-12）で封筒と data を定め、Ajv で検証する

- 概要: 本文を「封筒（共通の項目）」と「data（イベントごとの中身）」に分ける。形をスキーマファイルに書き、Consumer が受信時に検証する。
- メリット:
  - 言語に依存しない標準の書式。Scheduler の Input のように TypeScript 以外で書く Producer とも、同じファイルを共有できる
  - 違反の内容（どの項目がどう違うか）を、まとめて機械的に取り出せる
  - バージョンをファイル名とスキーマの値で表せる
- デメリット:
  - スキーマと TypeScript の型を別々に書くので、ずれるおそれがある
  - Ajv の分だけ Lambda のバンドルが大きくなる（約 314 KB）

### 選択肢B: TypeScript のコードだけで検証する（現状、または Zod などのライブラリ）

- 概要: 形の定義を Consumer のコードに置く。
- メリット:
  - 型と検証が 1 か所にまとまる
- デメリット:
  - TypeScript 以外の Producer（Scheduler の Input など）からは使えない
  - 現状のままでは、バージョンと冪等キーの課題が残る

### 選択肢C: CloudEvents 1.0 の形式を使う

- 概要: CNCF の標準のイベント形式（`specversion`、`id`、`source`、`type`、`time`、`data`）を使う。
- メリット:
  - 標準なので、対応するツールや他チームと形を合わせやすい
- デメリット:
  - `specversion` は CloudEvents 自体の版で、契約の版は `dataschema` などで別に表す必要がある
  - 今の連携は SQS の 1 本だけで、標準に合わせる利点がまだ小さい
- 備考: A の封筒は CloudEvents とほぼ 1 対 1 に対応する（`eventId`→`id`、`eventType`→`type`、`occurredAt`→`time`）。必要になれば移行できる。

### 選択肢D: EventBridge Schema Registry で管理する

- 概要: AWS のマネージドなスキーマ置き場を使う。
- メリット:
  - スキーマを AWS 上で一覧、共有できる
- デメリット:
  - EventBridge のイベントバスを使っていないので、自動での登録や検出が効かない
  - 登録しても受信時の検証はされず、結局 Consumer で検証が必要

### 比較表

| 判断基準 | A: JSON Schema + Ajv | B: コードだけ | C: CloudEvents | D: Schema Registry |
| --- | --- | --- | --- | --- |
| 正しさ | ◎ | ○ | ○（data の検証は別に必要） | △ |
| 冪等性 | ○（eventId を必須にする） | △ | ○（`id`） | △ |
| 独立した変更 | ○ | △ | ○ | ○ |
| 調査のしやすさ | ○ | △ | ○ | ○ |
| 手間 | ○ | ◎ | △ | △ |

## 4. 決定内容

**選択肢A を採用する。旧形式（封筒なし）は受け付けず、order.created v1 に一本化する。冪等キーは、SQS の `messageId` ではなく `eventId` にする。**

### 4.1 封筒の項目（order.created v1）

| 項目 | 型 | 内容 |
| --- | --- | --- |
| `schemaVersion` | `"1"`（文字列） | 契約のメジャーバージョン |
| `eventId` | 文字列（1〜256 文字） | イベントの ID。冪等キー。送り直しても同じ値にする |
| `eventType` | `"order.created"` | イベントの種類 |
| `occurredAt` | 日時（RFC 3339、UTC） | イベントが起きた時刻 |
| `source` | 文字列（1〜128 文字） | 送信元（例: `order-scheduler`） |
| `correlationId` | 文字列（1〜256 文字） | 追跡用の ID。ログに出す |
| `data.orderId` | 文字列（1〜256 文字） | 注文 ID。DynamoDB のキー（`ORDER#<orderId>`） |
| `data.amount` | 数値 | 金額 |

すべて必須。スキーマにない項目は、エラーにせず無視する。

### 4.2 バージョンのルール

| 変更 | 例 | 扱い |
| --- | --- | --- |
| 互換性のある変更 | 任意の項目を足す、説明を直す | v1 のまま。スキーマファイルを更新する |
| 互換性のない変更 | 必須の項目を足す、型を変える、項目を消す、値の意味を変える、制約を厳しくする | `order-created.v2.schema.json` を作る。Consumer を先に v1 と v2 の両方に対応させ、Producer の移行が終わってから v1 を外す |

### 4.3 冪等性

- 同じ `orderId` の項目がすでにあり、その `eventId` が今回と同じなら、処理済みとして成功を返す。
- `eventId` が違えば重複注文（`DUPLICATE_ORDER`）として失敗にする。
- Producer は、送り直すときに `eventId` を変えてはならない。

### 4.4 Scheduler が送る値

| 項目 | 値 | 理由 |
| --- | --- | --- |
| `eventId`、`data.orderId` | `<スケジュール名>:<aws.scheduler.scheduled-time>` | 予定時刻は再試行しても変わらないので、再試行が同じイベントになる |
| `occurredAt` | `<aws.scheduler.scheduled-time>` | |
| `correlationId` | `<aws.scheduler.execution-id>` | 試行ごとに変わる可能性があるので、冪等キーには使わず、追跡にだけ使う |
| `source` | `order-scheduler` | |

再試行は 10 回まで、1 時間以内とする（既定は 185 回、24 時間）。届けられなかったものは、Scheduler 用の DLQ（`<スケジュール名>-dlq`）に入れる。中身の形が違うので、ingest の DLQ とは分ける。スケジュールは `orderSchedule` を設定した環境（dev、emu）にだけ作り、prd には作らない。

### 4.5 契約違反の扱い

- ログの `reason` を `CONTRACT_VIOLATION` にし、`violations` に違反の内容を出す。本文はログに出さない。
- 他の失敗と同じく `batchItemFailures` で返し、`maxReceiveCount` 回の後に DLQ へ移す。再試行しても直らないが、仕組みを単純に保つため、DLQ へ直接は送らない。

採用理由:

- **正しさと独立した変更**: スキーマファイルが Producer と Consumer の共通の基準になる。Scheduler の Input も、CDK の単体テストで置き換え後の値をスキーマに通して確かめられる。
- **冪等性**: 送り直しと本当の重複を区別できるのは、Producer が決める `eventId` だけ。SQS の `messageId` は送るたびに変わる。
- **一本化**: 旧形式を送る Producer がまだないので、移行期間を設ける必要がない。今がいちばん安く変えられる。

採用しなかった理由:

- **B**: TypeScript 以外の Producer と形を共有できない。
- **C**: 今の規模では、標準に合わせる利点より、契約の版を別に表す手間が大きい。A から移行できる形にしておく。
- **D**: イベントバスを使っておらず、受信時の検証も別に必要になる。

## 5. 影響・結果（Consequences）

### 良い影響

- 本文の形が、コードを読まなくてもスキーマファイルで分かる。
- 送り直しや Scheduler の再試行が、DLQ に入らなくなる。
- ログと DynamoDB の項目に `eventId`、`correlationId`、`source` が残り、DLQ の調査で発生元まで追える。
- 契約違反が `CONTRACT_VIOLATION` として、ほかの失敗と区別できる。

### 悪い影響・トレードオフ

- 旧形式の本文は、すべて契約違反として DLQ に入る。
- スキーマ（`order-created.v1.schema.json`）と TypeScript の型（`contracts/index.ts`）を、手で合わせ続ける必要がある。
- Producer は `eventId` を作って保持する責任を負う。

### リスクと対策

| リスク | 影響度 | 発生可能性 | 対策 |
| --- | --- | --- | --- |
| 実際の AWS で、文字列の途中に書いた `<aws.scheduler.scheduled-time>` が置き換わらない | 高 | 低 | エミュレーターでは置き換わった（E-01）。dev にデプロイし、届いた本文を確認する。置き換わらなければ `eventId` を予定時刻だけにする |
| スキーマと型がずれる | 中 | 中 | 契約のテスト（K-01〜K-13）と S-02 で、型どおりの値がスキーマを通ることを確かめる。項目を足すときは両方を同じ変更で直す |
| 互換性のない変更を v1 のまま入れてしまう | 高 | 低 | 4.2 のルールに従い、スキーマの変更はレビューで確認する |
| スケジュール名を変えると `eventId` と `orderId` の作り方が変わる | 低 | 低 | 名前を変えた直後の 1 回だけ、同じ時刻の注文が別の注文になりうる。名前は変えない運用にする |
| `amount` に負の値や 0 が入る | 中 | 低 | v1 では制約を置いていない。業務上の範囲が決まったら、互換性のない変更として扱うかを判断する |

## 6. 実施計画（任意）

- [x] `cdk-app/contracts/order-created.v1.schema.json` と検証（`contracts/index.ts`）を作る
- [x] Consumer を v1 に一本化し、冪等キーを `eventId` に変える
- [x] CDK に `OrderSchedule`（Scheduler、送信用ロール、Scheduler 用 DLQ）を追加する
- [x] 単体テスト（契約 13 件、スケジュールの定義 5 件）と、エミュレーターのテスト（17 件）を成功させる
- [ ] dev にデプロイし、Scheduler が送った本文で `eventId` が置き換わっていることを確認する
- [ ] Scheduler 用 DLQ のアラームを付けるか決める
- [ ] この ADR を承認し、ステータスを Accepted にする
- 見直しタイミング: 新しい Producer かイベントの種類が増えたとき、互換性のない変更が必要になったとき

## 7. 参考資料

- [JSON Schema 2020-12](https://json-schema.org/draft/2020-12)
- [Ajv: JSON Schema 2020-12](https://ajv.js.org/json-schema.html)
- [EventBridge Scheduler: コンテキスト属性](https://docs.aws.amazon.com/scheduler/latest/UserGuide/managing-schedule-context-attributes.html)
- [EventBridge Scheduler: 再試行ポリシーと DLQ](https://docs.aws.amazon.com/scheduler/latest/UserGuide/configuring-schedule-dlq.html)
- [CloudEvents 1.0](https://github.com/cloudevents/spec/blob/main/cloudevents/spec.md)

## 変更履歴

| 日付 | 変更内容 | 変更者 |
| --- | --- | --- |
| 2026-12-29 | 初版作成 | （要記入） |
| 2027-01-01 | 関連ADRのリンクを、番号をそろえたファイル名に更新 | |
