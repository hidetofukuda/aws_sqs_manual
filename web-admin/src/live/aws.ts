// 本物の SQS を操作する部分。mock-store.ts と同じ役割を AWS SDK で実装している。
import {
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  ListMessageMoveTasksCommand,
  ListQueuesCommand,
  PurgeQueueCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
  StartMessageMoveTaskCommand,
} from '@aws-sdk/client-sqs';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { getConfig, type LiveConfig } from './config.js';

/** 中身を見たメッセージが、DLQ 上で他から見えなくなる秒数。この間だけ 1 件削除ができる */
export const PEEK_VISIBILITY_SECONDS = 30;

export interface QueueInfo {
  name: string;
  url: string;
  arn: string;
  visible: number;
  inFlight: number;
  /** 本体キューなら、設定されている DLQ の ARN */
  dlqArn?: string;
  /** DLQ なら、このキューを DLQ にしている本体キューの名前 */
  sources: string[];
}

export interface PeekedMessage {
  id: string;
  body: string;
  receiveCount: number;
  sentAt?: Date;
}

// ---- クライアント（設定が変わったら作り直す） ----

let cached: { key: string; sqs: SQSClient; sts: STSClient } | undefined;

const clients = (c: LiveConfig = getConfig()) => {
  const key = `${c.profile}|${c.region}`;
  if (cached?.key !== key) {
    const credentials = fromNodeProviderChain(c.profile ? { profile: c.profile } : {});
    cached = {
      key,
      sqs: new SQSClient({ region: c.region, credentials }),
      sts: new STSClient({ region: c.region, credentials }),
    };
  }
  return cached;
};

export const whoAmI = async (c: LiveConfig) => {
  const res = await clients(c).sts.send(new GetCallerIdentityCommand({}));
  return { accountId: res.Account ?? '', arn: res.Arn ?? '' };
};

// ---- キュー一覧 ----

const nameFromUrl = (url: string) => url.substring(url.lastIndexOf('/') + 1);

let queueCache = new Map<string, QueueInfo>();

export const listQueues = async (): Promise<QueueInfo[]> => {
  const { sqs } = clients();
  const prefix = getConfig().queuePrefix;

  const urls: string[] = [];
  let NextToken: string | undefined;
  do {
    const res = await sqs.send(new ListQueuesCommand({ QueueNamePrefix: prefix, MaxResults: 1000, NextToken }));
    urls.push(...(res.QueueUrls ?? []));
    NextToken = res.NextToken;
  } while (NextToken);

  const queues = await Promise.all(
    urls.map(async (url): Promise<QueueInfo> => {
      const res = await sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: url,
          AttributeNames: [
            'QueueArn',
            'ApproximateNumberOfMessages',
            'ApproximateNumberOfMessagesNotVisible',
            'RedrivePolicy',
          ],
        }),
      );
      const a = res.Attributes ?? {};
      let dlqArn: string | undefined;
      if (a.RedrivePolicy) {
        try {
          dlqArn = JSON.parse(a.RedrivePolicy).deadLetterTargetArn;
        } catch {
          // 読めなければ DLQ 無しとして扱う
        }
      }
      return {
        name: nameFromUrl(url),
        url,
        arn: a.QueueArn ?? '',
        visible: Number(a.ApproximateNumberOfMessages ?? 0),
        inFlight: Number(a.ApproximateNumberOfMessagesNotVisible ?? 0),
        dlqArn,
        sources: [],
      };
    }),
  );

  // 「どのキューの DLQ か」を逆引きする。DLQ 自身には RedrivePolicy が無いため
  const byArn = new Map(queues.map((q) => [q.arn, q]));
  for (const q of queues) {
    if (q.dlqArn) byArn.get(q.dlqArn)?.sources.push(q.name);
  }

  queues.sort((a, b) => a.name.localeCompare(b.name));
  queueCache = new Map(queues.map((q) => [q.name, q]));
  return queues;
};

/** 画面から渡されたキュー名は、一覧で取得済みのもの（＝接頭辞に一致するもの）だけ受け付ける */
export const resolveQueue = async (name: string): Promise<QueueInfo | undefined> => {
  if (!queueCache.has(name)) await listQueues();
  return queueCache.get(name);
};

export const isDlq = (q: QueueInfo) => q.sources.length > 0;

// ---- DLQ の中身を見る ----

/** 1 件削除に使う受信ハンドル。見たときにしか手に入らないので、ここで覚えておく */
const receiptHandles = new Map<string, { handle: string; expiresAt: number }>();
const handleKey = (queue: string, id: string) => `${queue}\n${id}`;

export const peekMessages = async (q: QueueInfo): Promise<PeekedMessage[]> => {
  const { sqs } = clients();
  const found = new Map<string, PeekedMessage>();

  // 1 回の受信では一部のメッセージしか返らないことがあるので、最大 3 回まで繰り返す
  for (let i = 0; i < 3 && found.size < 10; i++) {
    const res = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: q.url,
        MaxNumberOfMessages: 10,
        VisibilityTimeout: PEEK_VISIBILITY_SECONDS,
        WaitTimeSeconds: 1,
        MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'],
      }),
    );
    const messages = res.Messages ?? [];
    if (messages.length === 0) break;

    for (const m of messages) {
      if (!m.MessageId || found.has(m.MessageId)) continue;
      const attrs = m.Attributes ?? {};
      found.set(m.MessageId, {
        id: m.MessageId,
        body: m.Body ?? '',
        receiveCount: Number(attrs.ApproximateReceiveCount ?? 0),
        sentAt: attrs.SentTimestamp ? new Date(Number(attrs.SentTimestamp)) : undefined,
      });
      if (m.ReceiptHandle) {
        receiptHandles.set(handleKey(q.name, m.MessageId), {
          handle: m.ReceiptHandle,
          expiresAt: Date.now() + PEEK_VISIBILITY_SECONDS * 1000,
        });
      }
    }
  }
  return [...found.values()];
};

// ---- 削除・送信・戻す ----

export class UserFacingError extends Error {}

export const deleteMessage = async (q: QueueInfo, id: string): Promise<void> => {
  const key = handleKey(q.name, id);
  const entry = receiptHandles.get(key);
  if (!entry || entry.expiresAt < Date.now()) {
    receiptHandles.delete(key);
    throw new UserFacingError(
      `削除できるのは「中身を見る」を押してから ${PEEK_VISIBILITY_SECONDS} 秒以内です。もう一度「中身を見る」を押してください。`,
    );
  }
  await clients().sqs.send(new DeleteMessageCommand({ QueueUrl: q.url, ReceiptHandle: entry.handle }));
  receiptHandles.delete(key);
};

export const sendMessage = async (q: QueueInfo, body: string): Promise<string> => {
  const res = await clients().sqs.send(new SendMessageCommand({ QueueUrl: q.url, MessageBody: body }));
  return res.MessageId ?? '';
};

export const purgeQueue = async (q: QueueInfo): Promise<void> => {
  await clients().sqs.send(new PurgeQueueCommand({ QueueUrl: q.url }));
};

/** DLQ の全件を元のキューに戻す。DestinationArn を省略すると、移動元の本体キューに戻る */
export const startRedrive = async (dlq: QueueInfo): Promise<string> => {
  const res = await clients().sqs.send(new StartMessageMoveTaskCommand({ SourceArn: dlq.arn }));
  return res.TaskHandle ?? '';
};

export const listRedriveTasks = async (dlq: QueueInfo) => {
  const res = await clients().sqs.send(new ListMessageMoveTasksCommand({ SourceArn: dlq.arn, MaxResults: 5 }));
  return res.Results ?? [];
};

// ---- エラーを画面向けの文に変える ----

export const describeError = (err: unknown): string => {
  if (err instanceof UserFacingError) return err.message;
  const e = err as { name?: string; message?: string };
  const name = e?.name ?? 'Error';
  const message = e?.message ?? String(err);
  const profile = getConfig().profile || '<プロファイル名>';

  if (/CredentialsProviderError|ExpiredToken|TokenRefreshRequired|SSO|token.*expired/i.test(`${name} ${message}`)) {
    return `認証情報を取得できません。ターミナルで aws sso login --profile ${profile} を実行してから、もう一度試してください。（${name}）`;
  }
  if (/AccessDenied|not authorized/i.test(`${name} ${message}`)) {
    return `権限が足りません。プロファイル ${profile} のロールに SQS の権限があるか確認してください。（${name}: ${message}）`;
  }
  if (/PurgeQueueInProgress/.test(name)) {
    return '全件削除は 60 秒に 1 回までです。少し待ってから試してください。';
  }
  return `${name}: ${message}`;
};
