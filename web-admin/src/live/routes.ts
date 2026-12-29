// /live 以下のルーティング。本物の AWS に接続する。
import { Router, type Response } from 'express';
import { flash } from '../views.js';
import * as aws from './aws.js';
import { getConfig, getConnection, saveConfig, setConnection, validate, type LiveConfig } from './config.js';
import * as v from './views.js';

export const liveRouter = Router();

/** エラーは画面上部のお知らせ欄に出す（htmx の HX-Retarget で差し込み先を変える） */
const showError = (res: Response, message: string) => {
  res.setHeader('HX-Retarget', '#live-flash');
  res.setHeader('HX-Reswap', 'innerHTML');
  res.send(flash(message, 'error'));
};

const changed = (res: Response) => res.setHeader('HX-Trigger', 'live-changed');

/** 接続確認が済んでいなければ止める */
const requireConnection = (res: Response): boolean => {
  if (getConnection()) return true;
  showError(res, '先に接続設定を保存して、接続を確認してください。');
  return false;
};

/** 書き込みモードが OFF なら止める */
const requireWrite = (res: Response): boolean => {
  if (getConfig().allowWrite) return true;
  showError(res, '書き込みモードが OFF です。接続状態の欄でチェックを入れてください。');
  return false;
};

const resolveOrFail = async (res: Response, name: string) => {
  const q = await aws.resolveQueue(name);
  if (!q) showError(res, `キュー ${name} が見つかりません（接頭辞 ${getConfig().queuePrefix} に一致するキューだけ操作できます）。`);
  return q;
};

// ---- 接続設定 ----

liveRouter.get('/settings', (_req, res) => {
  res.send(v.settingsForm(getConfig()));
});

liveRouter.post('/settings', async (req, res) => {
  const next: LiveConfig = {
    profile: String(req.body?.profile ?? '').trim(),
    region: String(req.body?.region ?? '').trim(),
    expectedAccountId: String(req.body?.expectedAccountId ?? '').trim(),
    queuePrefix: String(req.body?.queuePrefix ?? '').trim(),
    allowWrite: false,
  };
  const errors = validate(next);
  if (errors.length > 0) return void res.send(v.settingsForm(next, errors));

  saveConfig(next);
  changed(res);
  try {
    const me = await aws.whoAmI(next);
    if (next.expectedAccountId && me.accountId !== next.expectedAccountId) {
      setConnection(undefined);
      res.send(
        v.settingsForm(next) +
          flash(`想定と違うアカウント（${me.accountId}）につながりました。プロファイルを確認してください。操作はできません。`, 'error'),
      );
      return;
    }
    setConnection({ ...me, checkedAt: new Date() });
    res.send(v.settingsForm(next) + flash(`アカウント ${me.accountId} に接続しました。`));
  } catch (err) {
    setConnection(undefined);
    res.send(v.settingsForm(next) + flash(aws.describeError(err), 'error'));
  }
});

liveRouter.get('/status', (_req, res) => {
  res.send(v.connectionStatus(getConfig(), getConnection()));
});

liveRouter.post('/write-mode', (req, res) => {
  const c = getConfig();
  c.allowWrite = req.body?.allowWrite === 'on';
  changed(res);
  res.send(v.connectionStatus(c, getConnection()));
});

// ---- 一覧・中身 ----

liveRouter.get('/queues', async (_req, res) => {
  if (!getConnection()) return void res.send(v.notConnected());
  try {
    res.send(v.queueTable(await aws.listQueues()));
  } catch (err) {
    res.send(flash(aws.describeError(err), 'error'));
  }
});

liveRouter.get('/queues/:name/messages', async (req, res) => {
  if (!requireConnection(res)) return;
  try {
    const q = await resolveOrFail(res, req.params.name);
    if (!q) return;
    if (!aws.isDlq(q)) return void showError(res, '中身を見られるのは DLQ だけです。');
    res.send(v.messagesPanel(q, await aws.peekMessages(q), getConfig().allowWrite));
  } catch (err) {
    showError(res, aws.describeError(err));
  }
});

liveRouter.get('/send-form', async (_req, res) => {
  if (!getConnection()) return void res.send(v.notConnected());
  try {
    res.send(v.sendForm(await aws.listQueues(), getConfig().allowWrite));
  } catch (err) {
    res.send(flash(aws.describeError(err), 'error'));
  }
});

// ---- 書き込み系（書き込みモードが ON のときだけ） ----

liveRouter.delete('/queues/:name/messages/:id', async (req, res) => {
  if (!requireConnection(res) || !requireWrite(res)) return;
  try {
    const q = await resolveOrFail(res, req.params.name);
    if (!q) return;
    if (!aws.isDlq(q)) return void showError(res, '削除できるのは DLQ のメッセージだけです。');
    await aws.deleteMessage(q, req.params.id);
    changed(res);
    res.send('');
  } catch (err) {
    showError(res, aws.describeError(err));
  }
});

liveRouter.post('/queues/:name/redrive', async (req, res) => {
  if (!requireConnection(res) || !requireWrite(res)) return;
  try {
    const q = await resolveOrFail(res, req.params.name);
    if (!q) return;
    if (!aws.isDlq(q)) return void showError(res, '戻す処理は DLQ に対してだけ実行できます。');
    await aws.startRedrive(q);
    changed(res);
    res.send(
      flash(`${q.name} から元のキューに戻す処理を開始しました。件数が多いと数分かかります。`) +
        `<button class="secondary" hx-get="/live/queues/${encodeURIComponent(q.name)}/redrive" hx-target="#redrive-status">戻す処理の進捗</button><div id="redrive-status"></div>`,
    );
  } catch (err) {
    showError(res, aws.describeError(err));
  }
});

liveRouter.get('/queues/:name/redrive', async (req, res) => {
  if (!requireConnection(res)) return;
  try {
    const q = await resolveOrFail(res, req.params.name);
    if (!q) return;
    res.send(v.redriveTasks(await aws.listRedriveTasks(q)));
  } catch (err) {
    showError(res, aws.describeError(err));
  }
});

liveRouter.post('/queues/:name/purge', async (req, res) => {
  if (!requireConnection(res) || !requireWrite(res)) return;
  try {
    const q = await resolveOrFail(res, req.params.name);
    if (!q) return;
    if (!aws.isDlq(q)) return void showError(res, '全件削除は DLQ に対してだけ実行できます。');
    await aws.purgeQueue(q);
    changed(res);
    res.send(flash(`${q.name} の全件削除を受け付けました。反映まで最大 60 秒かかります。`));
  } catch (err) {
    showError(res, aws.describeError(err));
  }
});

liveRouter.post('/send', async (req, res) => {
  if (!requireConnection(res) || !requireWrite(res)) return;
  const body = String(req.body?.body ?? '').trim();
  if (!body) return void showError(res, '本文を入力してください。');
  try {
    const q = await resolveOrFail(res, String(req.body?.queue ?? ''));
    if (!q) return;
    if (aws.isDlq(q)) return void showError(res, 'DLQ には送信できません。本体のキューを選んでください。');
    const id = await aws.sendMessage(q, body);
    changed(res);
    res.send(flash(`${q.name} に送信しました。MessageId: ${id}`));
  } catch (err) {
    showError(res, aws.describeError(err));
  }
});
