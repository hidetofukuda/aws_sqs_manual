// htmx に返す HTML の断片。メッセージ本文は任意の文字列なので、必ずエスケープしてから埋め込む。
import type { Message, Queue } from './mock-store.js';

export const escapeHtml = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const formatTime = (d: Date): string =>
  d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false });

const prettyBody = (body: string): string => {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
};

export const queueTable = (queues: Queue[]): string => `
<table>
  <thead>
    <tr><th>キュー</th><th>種類</th><th class="num">利用可能</th><th class="num">処理中</th><th></th></tr>
  </thead>
  <tbody>
    ${queues
      .map((q) => {
        const isDlq = Boolean(q.sourceQueue);
        const name = escapeHtml(q.name);
        const count = q.messages.length;
        return `
    <tr class="${isDlq && count > 0 ? 'alert' : ''}">
      <td><code>${name}</code></td>
      <td>${isDlq ? `<span class="badge dlq">DLQ</span>` : `<span class="badge">本体</span>`}</td>
      <td class="num">${count}</td>
      <td class="num">${q.inFlight}</td>
      <td>${
        isDlq
          ? `<button hx-get="/queues/${name}/messages" hx-target="#messages">中身を見る</button>`
          : `<span class="muted" title="本体のキューで中身を見ると受信回数が増え、DLQ に移るきっかけになるため">中身は見ない</span>`
      }</td>
    </tr>`;
      })
      .join('')}
  </tbody>
</table>`;

export const messageRow = (queue: string, m: Message): string => `
<tr>
  <td><code title="${escapeHtml(m.id)}">${escapeHtml(m.id.slice(0, 8))}…</code></td>
  <td><pre>${escapeHtml(prettyBody(m.body))}</pre></td>
  <td class="num">${m.receiveCount}</td>
  <td>${formatTime(m.sentAt)}</td>
  <td>
    <button class="danger"
      hx-delete="/queues/${escapeHtml(queue)}/messages/${escapeHtml(m.id)}"
      hx-confirm="このメッセージを削除します。元に戻せません。よろしいですか？"
      hx-target="closest tr" hx-swap="outerHTML">削除</button>
  </td>
</tr>`;

export const messagesPanel = (q: Queue, messages: Message[]): string => {
  const name = escapeHtml(q.name);
  return `
<div class="panel-head">
  <h2><code>${name}</code> の中身</h2>
  <div class="actions">
    <button hx-post="/queues/${name}/redrive"
      hx-confirm="DLQ の全件を ${escapeHtml(q.sourceQueue ?? '')} に戻します。よろしいですか？"
      hx-target="#messages">全件を元のキューに戻す</button>
    <button class="danger" hx-post="/queues/${name}/purge"
      hx-confirm="DLQ を全件削除します。元に戻せません。よろしいですか？"
      hx-target="#messages">全件削除</button>
  </div>
</div>
<p class="note">見るたびに受信回数が 1 増えます（SQS には「見るだけ」の API がないため）。表示は最大 10 件です。</p>
${
  messages.length === 0
    ? `<p class="empty">メッセージはありません。</p>`
    : `<table>
  <thead><tr><th>MessageId</th><th>本文</th><th class="num">受信回数</th><th>送信日時</th><th></th></tr></thead>
  <tbody>${messages.map((m) => messageRow(q.name, m)).join('')}</tbody>
</table>`
}`;
};

export const flash = (text: string, kind: 'ok' | 'error' = 'ok'): string =>
  `<p class="flash ${kind}">${escapeHtml(text)}</p>`;
