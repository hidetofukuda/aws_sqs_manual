// SQS の代わりにメモリ上でキューを再現するモック。
// 本物に差し替えるときは、このファイルの関数を AWS SDK の呼び出しに置き換える。
import { randomUUID } from 'node:crypto';

export interface Message {
  id: string;
  body: string;
  sentAt: Date;
  receiveCount: number;
}

export interface Queue {
  name: string;
  /** DLQ なら、移動元の本体キュー名 */
  sourceQueue?: string;
  /** 本体キューなら、DLQ のキュー名 */
  dlq?: string;
  messages: Message[];
  /** 処理中（可視性タイムアウト中）の件数。モックなので固定値 */
  inFlight: number;
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

const queues = new Map<string, Queue>([
  [
    'dev-ingest',
    {
      name: 'dev-ingest',
      dlq: 'dev-ingest-dlq',
      inFlight: 1,
      messages: [
        { id: randomUUID(), body: '{"orderId":"010","amount":3200}', sentAt: minutesAgo(1), receiveCount: 0 },
      ],
    },
  ],
  [
    'dev-ingest-dlq',
    {
      name: 'dev-ingest-dlq',
      sourceQueue: 'dev-ingest',
      inFlight: 0,
      messages: [
        { id: randomUUID(), body: '{"orderId":"001","amount":9999}', sentAt: minutesAgo(42), receiveCount: 4 },
        { id: randomUUID(), body: 'not-json', sentAt: minutesAgo(35), receiveCount: 4 },
        { id: randomUUID(), body: '{"orderId":"002"}', sentAt: minutesAgo(35), receiveCount: 5 },
        { id: randomUUID(), body: '<script>alert("xss")</script>', sentAt: minutesAgo(12), receiveCount: 4 },
      ],
    },
  ],
]);

export const listQueues = (): Queue[] => [...queues.values()];

export const getQueue = (name: string): Queue | undefined => queues.get(name);

/** DLQ の中身を見る。本物の ReceiveMessage と同じく、見るたびに受信回数が増える */
export const peekMessages = (name: string): Message[] => {
  const q = queues.get(name);
  if (!q) return [];
  for (const m of q.messages) m.receiveCount += 1;
  return q.messages.slice(0, 10);
};

export const sendMessage = (name: string, body: string): Message | undefined => {
  const q = queues.get(name);
  if (!q) return undefined;
  const m: Message = { id: randomUUID(), body, sentAt: new Date(), receiveCount: 0 };
  q.messages.push(m);
  return m;
};

export const deleteMessage = (name: string, id: string): boolean => {
  const q = queues.get(name);
  if (!q) return false;
  const before = q.messages.length;
  q.messages = q.messages.filter((m) => m.id !== id);
  return q.messages.length < before;
};

export const purgeQueue = (name: string): number => {
  const q = queues.get(name);
  if (!q) return 0;
  const n = q.messages.length;
  q.messages = [];
  return n;
};

/** DLQ の全件を元のキューに戻す（StartMessageMoveTask の代わり）。受信回数はリセットされる */
export const redrive = (dlqName: string): number => {
  const dlq = queues.get(dlqName);
  const source = dlq?.sourceQueue ? queues.get(dlq.sourceQueue) : undefined;
  if (!dlq || !source) return 0;
  const moved = dlq.messages.map((m) => ({ ...m, receiveCount: 0 }));
  source.messages.push(...moved);
  dlq.messages = [];
  return moved.length;
};
