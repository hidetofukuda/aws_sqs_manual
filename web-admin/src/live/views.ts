// 本物の SQS 用の HTML 断片。値はすべて escapeHtml を通してから埋め込む。
import type { ListMessageMoveTasksResultEntry as MessageMoveTask } from '@aws-sdk/client-sqs';
import { escapeHtml as h, flash } from '../views.js';
import { isDlq, PEEK_VISIBILITY_SECONDS, type PeekedMessage, type QueueInfo } from './aws.js';
import type { Connection, LiveConfig, ValidationError } from './config.js';

const formatTime = (d?: Date) =>
  d ? d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false }) : '-';

const prettyBody = (body: string) => {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
};

const disabledAttr = (allowWrite: boolean) =>
  allowWrite ? '' : 'disabled title="書き込みモードが OFF です"';

// ---- 接続設定 ----

export const settingsForm = (c: LiveConfig, errors: ValidationError[] = []) => {
  const err = (f: keyof LiveConfig) => {
    const e = errors.find((x) => x.field === f);
    return e ? `<span class="field-error">${h(e.message)}</span>` : '';
  };
  return `
<form class="settings" hx-post="/live/settings" hx-target="#settings" hx-swap="innerHTML">
  <label>プロファイル名
    <input name="profile" value="${h(c.profile)}" placeholder="例: my-sso-dev（空なら既定の認証情報）" autocomplete="off">
    ${err('profile')}
  </label>
  <label>リージョン
    <input name="region" value="${h(c.region)}" placeholder="ap-northeast-1" autocomplete="off">
    ${err('region')}
  </label>
  <label>想定するアカウント ID
    <input name="expectedAccountId" value="${h(c.expectedAccountId)}" placeholder="12 桁。違うアカウントにつながったら止める" inputmode="numeric" autocomplete="off">
    ${err('expectedAccountId')}
  </label>
  <label>キュー名の接頭辞
    <input name="queuePrefix" value="${h(c.queuePrefix)}" placeholder="例: dev-" autocomplete="off">
    ${err('queuePrefix')}
  </label>
  <div class="actions"><button type="submit">保存して接続を確認</button></div>
  <p class="note">認証情報そのものは保存しません。事前にターミナルで <code>aws sso login --profile &lt;プロファイル名&gt;</code> を実行してください。設定は <code>live-config.local.json</code> に保存されます（Git 管理外）。</p>
</form>`;
};

export const connectionStatus = (c: LiveConfig, conn?: Connection, error?: string) => {
  if (error) return flash(error, 'error');
  if (!conn) return `<p class="muted">未接続です。接続設定を入力してください。</p>`;
  return `
<div class="status">
  <span class="badge ok">接続中</span>
  <span>アカウント <code>${h(conn.accountId)}</code></span>
  <span>リージョン <code>${h(c.region)}</code></span>
  <span>接頭辞 <code>${h(c.queuePrefix)}</code></span>
  <span class="muted" title="${h(conn.arn)}">${h(conn.arn.replace(/^arn:aws:sts::\d+:/, ''))}</span>
</div>
<form class="write-mode" hx-post="/live/write-mode" hx-target="#connection" hx-trigger="change">
  <label class="toggle">
    <input type="checkbox" name="allowWrite" value="on" ${c.allowWrite ? 'checked' : ''}>
    書き込みモード（削除・戻す・送信を有効にする）
  </label>
  ${c.allowWrite ? '<span class="badge dlq">本物のキューを変更できます</span>' : ''}
</form>`;
};

// ---- キュー一覧 ----

export const queueTable = (queues: QueueInfo[]) => {
  if (queues.length === 0) {
    return `<p class="empty">接頭辞に一致するキューがありません。</p>`;
  }
  const rows = queues
    .map((q) => {
      const dlq = isDlq(q);
      const name = h(q.name);
      return `
    <tr class="${dlq && q.visible > 0 ? 'alert' : ''}">
      <td><code>${name}</code></td>
      <td>${
        dlq
          ? `<span class="badge dlq">DLQ</span> <span class="muted">← ${q.sources.map(h).join(', ')}</span>`
          : `<span class="badge">${q.dlqArn ? '本体' : 'DLQ なし'}</span>`
      }</td>
      <td class="num">${q.visible}</td>
      <td class="num">${q.inFlight}</td>
      <td>${
        dlq
          ? `<button hx-get="/live/queues/${name}/messages" hx-target="#messages">中身を見る</button>`
          : `<span class="muted" title="本体のキューで中身を見ると受信回数が増え、DLQ に移るきっかけになるため">中身は見ない</span>`
      }</td>
    </tr>`;
    })
    .join('');
  return `
<table>
  <thead><tr><th>キュー</th><th>種類</th><th class="num">利用可能</th><th class="num">処理中</th><th></th></tr></thead>
  <tbody>${rows}</tbody>
</table>
<p class="note">件数はおおよその値（Approximate）です。</p>`;
};

// ---- DLQ の中身 ----

const messageRow = (q: QueueInfo, m: PeekedMessage, allowWrite: boolean) => `
<tr>
  <td><code title="${h(m.id)}">${h(m.id.slice(0, 8))}…</code></td>
  <td><pre>${h(prettyBody(m.body))}</pre></td>
  <td class="num">${m.receiveCount}</td>
  <td>${formatTime(m.sentAt)}</td>
  <td>
    <button class="danger" ${disabledAttr(allowWrite)}
      hx-delete="/live/queues/${h(q.name)}/messages/${encodeURIComponent(m.id)}"
      hx-confirm="本物の DLQ からこのメッセージを削除します。元に戻せません。よろしいですか？"
      hx-target="closest tr" hx-swap="outerHTML">削除</button>
  </td>
</tr>`;

export const messagesPanel = (q: QueueInfo, messages: PeekedMessage[], allowWrite: boolean) => {
  const name = h(q.name);
  return `
<div class="panel-head">
  <h2><code>${name}</code> の中身</h2>
  <div class="actions">
    <button ${disabledAttr(allowWrite)} hx-post="/live/queues/${name}/redrive"
      hx-confirm="DLQ の全件を元のキュー（${h(q.sources.join(', '))}）に戻します。原因は直っていますか？"
      hx-target="#messages">全件を元のキューに戻す</button>
    <button class="secondary" hx-get="/live/queues/${name}/redrive" hx-target="#redrive-status">戻す処理の進捗</button>
    <button class="danger" ${disabledAttr(allowWrite)} hx-post="/live/queues/${name}/purge"
      hx-confirm="本物の DLQ を全件削除します。元に戻せません。よろしいですか？"
      hx-target="#messages">全件削除</button>
  </div>
</div>
<p class="note">見るたびに受信回数が 1 増え、${PEEK_VISIBILITY_SECONDS} 秒間は DLQ 上で見えなくなります（SQS には「見るだけ」の API がないため）。1 件削除はこの ${PEEK_VISIBILITY_SECONDS} 秒の間だけできます。表示は最大 10 件です。</p>
<div id="redrive-status"></div>
${
  messages.length === 0
    ? `<p class="empty">メッセージはありません（他の人が見ている途中の ${PEEK_VISIBILITY_SECONDS} 秒間も表示されません）。</p>`
    : `<table>
  <thead><tr><th>MessageId</th><th>本文</th><th class="num">受信回数</th><th>送信日時</th><th></th></tr></thead>
  <tbody>${messages.map((m) => messageRow(q, m, allowWrite)).join('')}</tbody>
</table>`
}`;
};

export const redriveTasks = (tasks: MessageMoveTask[]) => {
  if (tasks.length === 0) return `<p class="muted">戻す処理の履歴はありません。</p>`;
  return `
<table>
  <thead><tr><th>状態</th><th class="num">移動済み</th><th class="num">対象</th><th>開始</th><th>失敗理由</th></tr></thead>
  <tbody>${tasks
    .map(
      (t) => `
    <tr>
      <td>${h(t.Status ?? '-')}</td>
      <td class="num">${t.ApproximateNumberOfMessagesMoved ?? 0}</td>
      <td class="num">${t.ApproximateNumberOfMessagesToMove ?? '-'}</td>
      <td>${formatTime(t.StartedTimestamp ? new Date(t.StartedTimestamp) : undefined)}</td>
      <td>${h(t.FailureReason ?? '')}</td>
    </tr>`,
    )
    .join('')}</tbody>
</table>`;
};

// ---- テスト送信 ----

export const sendForm = (queues: QueueInfo[], allowWrite: boolean) => {
  const targets = queues.filter((q) => !isDlq(q));
  if (targets.length === 0) return `<p class="muted">送信できる本体キューがありません。</p>`;
  return `
<form hx-post="/live/send" hx-target="#live-send-result">
  <label>送信先
    <select name="queue">${targets.map((q) => `<option value="${h(q.name)}">${h(q.name)}</option>`).join('')}</select>
  </label>
  <textarea name="body" rows="3">{"orderId":"001","amount":1000}</textarea>
  <div class="actions">
    <button type="submit" ${disabledAttr(allowWrite)}
      hx-confirm="本物のキューにメッセージを送信します。Lambda が処理し、DynamoDB に書き込まれることがあります。よろしいですか？">送信</button>
    <button type="button" class="secondary" onclick="this.form.body.value='not-json'">壊れたメッセージを入れる</button>
  </div>
</form>
<div id="live-send-result"></div>`;
};

export const notConnected = () => `<p class="muted">接続すると表示されます。</p>`;
