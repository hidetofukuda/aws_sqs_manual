// SQS 管理画面。
//   /           … モック版（AWS には接続せず、mock-store のダミーデータを操作する）
//   /live.html  … AWS 接続版（/live 以下の API が本物の SQS を操作する）
import express from 'express';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveRouter } from './live/routes.js';
import * as store from './mock-store.js';
import { flash, messagesPanel, queueTable } from './views.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const htmxPath = require.resolve('htmx.org/dist/htmx.min.js');

const HOST = '127.0.0.1'; // 同じ PC からだけ開けるようにする
const PORT = Number(process.env.PORT ?? 3000);

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(here, '..', 'public')));
app.get('/vendor/htmx.min.js', (_req, res) => res.sendFile(htmxPath));
app.use('/live', liveRouter);

// 件数の一覧
app.get('/queues', (_req, res) => {
  res.send(queueTable(store.listQueues()));
});

// DLQ の中身を見る（DLQ 以外は見せない）
app.get('/queues/:name/messages', (req, res) => {
  const q = store.getQueue(req.params.name);
  if (!q) return void res.status(404).send(flash('キューが見つかりません', 'error'));
  if (!q.sourceQueue) {
    return void res.status(400).send(flash('中身を見られるのは DLQ だけです', 'error'));
  }
  res.send(messagesPanel(q, store.peekMessages(q.name)));
});

// テスト送信
app.post('/queues/:name/messages', (req, res) => {
  const body = String(req.body?.body ?? '').trim();
  if (!body) return void res.send(flash('本文を入力してください', 'error'));
  const m = store.sendMessage(req.params.name, body);
  if (!m) return void res.status(404).send(flash('キューが見つかりません', 'error'));
  let note = '';
  try {
    JSON.parse(body);
  } catch {
    note = '（JSON ではないので、本物なら処理に失敗して約 9 分後に DLQ に移ります）';
  }
  res.setHeader('HX-Trigger', 'queues-changed');
  res.send(flash(`${req.params.name} に送信しました。MessageId: ${m.id.slice(0, 8)}… ${note}`));
});

// 1 件削除。htmx は返した HTML で行を置き換えるので、空文字を返すと行が消える
app.delete('/queues/:name/messages/:id', (req, res) => {
  store.deleteMessage(req.params.name, req.params.id);
  res.setHeader('HX-Trigger', 'queues-changed');
  res.send('');
});

// 全件を元のキューに戻す
app.post('/queues/:name/redrive', (req, res) => {
  const n = store.redrive(req.params.name);
  res.setHeader('HX-Trigger', 'queues-changed');
  res.send(flash(`${n} 件を元のキューに戻しました`));
});

// 全件削除
app.post('/queues/:name/purge', (req, res) => {
  const n = store.purgeQueue(req.params.name);
  res.setHeader('HX-Trigger', 'queues-changed');
  res.send(flash(`${n} 件を削除しました`));
});

app.listen(PORT, HOST, () => {
  console.log(`SQS 管理画面（モック）    : http://${HOST}:${PORT}/`);
  console.log(`SQS 管理画面（AWS 接続）  : http://${HOST}:${PORT}/live.html`);
});
