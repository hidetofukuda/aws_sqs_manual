import { randomBytes, randomUUID } from 'node:crypto';
import {
  type AttributeValue,
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  GetItemCommand,
  waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import {
  CreateQueueCommand,
  DeleteMessageCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  type Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import type { SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import type { OrderCreatedV1 } from '../../../cdk-app/contracts';
import { devConfig } from '../../../cdk-app/lib/config';

export type Handler = (event: SQSEvent) => Promise<SQSBatchResponse>;

/** 本番は 180 秒。再配信を待つ時間を縮めるため、テストでは 1 秒にする */
export const VISIBILITY_TIMEOUT_SECONDS = 1;
export const MAX_RECEIVE_COUNT = devConfig.maxReceiveCount;

export const dynamodb = new DynamoDBClient({});
// 既定ではキュー URL のホストに接続先が切り替わるので、AWS_ENDPOINT_URL に固定する
export const sqs = new SQSClient({ useQueueUrlAsEndpoint: false });

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const uniqueName = (prefix: string): string => `${prefix}-${randomBytes(6).toString('hex')}`;

// ---- DynamoDB ----

/** app-stack.ts の OrderTable と同じキー構成のテーブルを作る */
export const createOrderTable = async (): Promise<string> => {
  const TableName = uniqueName('emu-orders');
  await dynamodb.send(
    new CreateTableCommand({
      TableName,
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }],
      BillingMode: 'PAY_PER_REQUEST',
    }),
  );
  await waitUntilTableExists({ client: dynamodb, maxWaitTime: 30, minDelay: 1 }, { TableName });
  return TableName;
};

export const deleteTable = async (TableName: string): Promise<void> => {
  await dynamodb.send(new DeleteTableCommand({ TableName }));
};

export const getOrder = async (
  TableName: string,
  orderId: string,
): Promise<Record<string, AttributeValue> | undefined> => {
  const { Item } = await dynamodb.send(
    new GetItemCommand({ TableName, Key: { pk: { S: `ORDER#${orderId}` } }, ConsistentRead: true }),
  );
  return Item;
};

/** ハンドラーは読み込み時に TABLE_NAME を確定するので、設定してから require する */
export const loadHandler = (tableName: string): Handler => {
  process.env.TABLE_NAME = tableName;
  return require('../../../cdk-app/lambda/consumer/index').handler;
};

// ---- イベントとログ ----

/** order.created v1 のイベント。eventId は毎回新しくなる（別のイベント） */
export const orderEvent = (
  orderId: unknown,
  amount: unknown,
  overrides: Partial<Record<keyof OrderCreatedV1, unknown>> = {},
): OrderCreatedV1 =>
  ({
    schemaVersion: '1',
    eventId: randomUUID(),
    eventType: 'order.created',
    occurredAt: new Date().toISOString(),
    source: 'emulator-test',
    correlationId: randomUUID(),
    data: { orderId, amount },
    ...overrides,
  }) as OrderCreatedV1;

/** orderEvent() を SQS の本文（JSON 文字列）にする */
export const order = (orderId: unknown, amount: unknown, overrides?: Parameters<typeof orderEvent>[2]): string =>
  JSON.stringify(orderEvent(orderId, amount, overrides));

/** 手で組み立てる SQS レコード */
export const makeRecord = (body: string, overrides: Partial<SQSRecord> = {}): SQSRecord => ({
  messageId: randomUUID(),
  receiptHandle: 'dummy-receipt-handle',
  body,
  attributes: {
    ApproximateReceiveCount: '1',
    SentTimestamp: String(Date.now()),
    SenderId: '000000000000',
    ApproximateFirstReceiveTimestamp: String(Date.now()),
  },
  messageAttributes: {},
  md5OfBody: '',
  eventSource: 'aws:sqs',
  eventSourceARN: 'arn:aws:sqs:us-east-1:000000000000:dummy',
  awsRegion: 'us-east-1',
  ...overrides,
});

export interface LogEntry {
  level: string;
  msg?: string;
  reason?: string;
  messageId: string;
  eventId?: string;
  correlationId?: string;
  receiveCount?: string;
  violations?: string[];
}

/** ハンドラーの JSON ログを集める。後始末は afterEach の jest.restoreAllMocks() で行う */
export const captureLogs = (): LogEntry[] => {
  const entries: LogEntry[] = [];
  const collect = (line: string) => void entries.push(JSON.parse(line));
  jest.spyOn(console, 'log').mockImplementation(collect);
  jest.spyOn(console, 'error').mockImplementation(collect);
  return entries;
};

// ---- SQS ----

export interface QueuePair {
  queueUrl: string;
  queueArn: string;
  dlqUrl: string;
}

const createQueue = async (name: string, attributes: Record<string, string>) => {
  const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: name, Attributes: attributes }));
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({ QueueUrl, AttributeNames: ['QueueArn'] }),
  );
  return { url: QueueUrl!, arn: Attributes!.QueueArn! };
};

/** queue-with-dlq.ts と同じく、本体キューと DLQ を組で作る */
export const createQueuePair = async (): Promise<QueuePair> => {
  const name = uniqueName('emu-ingest');
  const dlq = await createQueue(`${name}-dlq`, {});
  const queue = await createQueue(name, {
    VisibilityTimeout: String(VISIBILITY_TIMEOUT_SECONDS),
    RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlq.arn, maxReceiveCount: MAX_RECEIVE_COUNT }),
  });
  return { queueUrl: queue.url, queueArn: queue.arn, dlqUrl: dlq.url };
};

export const deleteQueuePair = async ({ queueUrl, dlqUrl }: QueuePair): Promise<void> => {
  for (const QueueUrl of [queueUrl, dlqUrl]) {
    await sqs.send(new DeleteQueueCommand({ QueueUrl }));
  }
};

/** 受信できる・処理中・遅延中を合わせた件数。0 ならキューに何も残っていない */
export const countMessages = async (QueueUrl: string): Promise<number> => {
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl,
      AttributeNames: [
        'ApproximateNumberOfMessages',
        'ApproximateNumberOfMessagesNotVisible',
        'ApproximateNumberOfMessagesDelayed',
      ],
    }),
  );
  return Object.values(Attributes!).reduce((sum, value) => sum + Number(value), 0);
};

const receive = async (QueueUrl: string, VisibilityTimeout?: number): Promise<Message[]> => {
  const { Messages } = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl,
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: 1,
      VisibilityTimeout,
      MessageSystemAttributeNames: ['All'],
    }),
  );
  return Messages ?? [];
};

/**
 * Lambda のイベントソースマッピングの代わり。1 回受信してハンドラーに渡し、
 * batchItemFailures に入っていないメッセージだけを削除する。
 */
export const poll = async (pair: QueuePair, handler: Handler): Promise<SQSRecord[]> => {
  const messages = await receive(pair.queueUrl);
  if (messages.length === 0) return [];

  const records = messages.map((m) =>
    makeRecord(m.Body!, {
      messageId: m.MessageId!,
      receiptHandle: m.ReceiptHandle!,
      attributes: m.Attributes as unknown as SQSRecord['attributes'],
      md5OfBody: m.MD5OfBody!,
      eventSourceARN: pair.queueArn,
    }),
  );
  const { batchItemFailures } = await handler({ Records: records });
  const failedIds = new Set(batchItemFailures.map((f) => f.itemIdentifier));
  for (const record of records) {
    if (failedIds.has(record.messageId)) continue;
    await sqs.send(new DeleteMessageCommand({ QueueUrl: pair.queueUrl, ReceiptHandle: record.receiptHandle }));
  }
  return records;
};

/** DLQ に expected 件たまるまで poll() を続け、処理したレコードをすべて返す */
export const pollUntilDlqHas = async (
  pair: QueuePair,
  handler: Handler,
  expected: number,
): Promise<SQSRecord[]> => {
  const processed: SQSRecord[] = [];
  const deadline = Date.now() + 30_000;
  while ((await countMessages(pair.dlqUrl)) < expected) {
    if (Date.now() > deadline) {
      throw new Error(`30 秒以内に DLQ が ${expected} 件になりませんでした（処理回数: ${processed.length}）`);
    }
    processed.push(...(await poll(pair, handler)));
  }
  return processed;
};

/** DLQ の中身を読む（削除はしない）。1 回の受信で全件返るとは限らないので、件数分まで繰り返す */
export const readDlq = async (dlqUrl: string): Promise<Message[]> => {
  const total = await countMessages(dlqUrl);
  const found = new Map<string, Message>();
  for (let i = 0; i < 10 && found.size < total; i++) {
    for (const m of await receive(dlqUrl, 30)) found.set(m.MessageId!, m);
  }
  return [...found.values()];
};
