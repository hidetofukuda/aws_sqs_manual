import { SendMessageCommand } from '@aws-sdk/client-sqs';
import {
  captureLogs,
  countMessages,
  createOrderTable,
  createQueuePair,
  deleteQueuePair,
  deleteTable,
  dynamodb,
  getOrder,
  type Handler,
  loadHandler,
  type LogEntry,
  MAX_RECEIVE_COUNT,
  poll,
  pollUntilDlqHas,
  type QueuePair,
  readDlq,
  sleep,
  sqs,
  VISIBILITY_TIMEOUT_SECONDS,
} from './helpers';

/** 残っていれば再配信されるはずの時間（可視性タイムアウト + 余裕）を待つ */
const waitForRedelivery = () => sleep(VISIBILITY_TIMEOUT_SECONDS * 1000 + 500);

describe('SQS → ハンドラー → DynamoDB → DLQ', () => {
  let tableName: string;
  let handler: Handler;
  let pair: QueuePair | undefined;
  let logs: LogEntry[];

  const sendMessage = async (body: string): Promise<string> => {
    const { MessageId } = await sqs.send(
      new SendMessageCommand({ QueueUrl: pair!.queueUrl, MessageBody: body }),
    );
    return MessageId!;
  };

  beforeAll(async () => {
    tableName = await createOrderTable();
    handler = loadHandler(tableName);
  });

  beforeEach(async () => {
    logs = captureLogs();
    pair = await createQueuePair();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (pair) await deleteQueuePair(pair);
    pair = undefined;
  });

  afterAll(async () => {
    if (tableName) await deleteTable(tableName);
    dynamodb.destroy();
    sqs.destroy();
  });

  test('P-01 正常なメッセージは保存されてキューから消え、再配信されない', async () => {
    const messageId = await sendMessage(JSON.stringify({ orderId: 'P01', amount: 1000 }));

    const processed = await poll(pair!, handler);
    expect(processed.map((r) => r.messageId)).toEqual([messageId]);
    expect(await getOrder(tableName, 'P01')).toMatchObject({
      amount: { N: '1000' },
      messageId: { S: messageId },
    });

    await waitForRedelivery();
    expect(await poll(pair!, handler)).toEqual([]);
    expect(await countMessages(pair!.queueUrl)).toBe(0);
    expect(await countMessages(pair!.dlqUrl)).toBe(0);
  });

  test('P-02 重複注文はちょうど maxReceiveCount 回処理された後、DLQ に移る', async () => {
    expect(MAX_RECEIVE_COUNT).toBe(3); // 仕様書の期待値。devConfig を変えたら仕様書も見直す
    await sendMessage(JSON.stringify({ orderId: 'P02', amount: 1000 }));
    expect(await poll(pair!, handler)).toHaveLength(1);

    const body = JSON.stringify({ orderId: 'P02', amount: 9999 });
    const duplicateId = await sendMessage(body);
    const processed = await pollUntilDlqHas(pair!, handler, 1);

    expect(processed.map((r) => r.messageId)).toEqual(Array(MAX_RECEIVE_COUNT).fill(duplicateId));
    expect(processed.map((r) => r.attributes.ApproximateReceiveCount)).toEqual(['1', '2', '3']);
    expect(logs.filter((l) => l.messageId === duplicateId).map((l) => l.reason)).toEqual(
      Array(MAX_RECEIVE_COUNT).fill('DUPLICATE_ORDER'),
    );

    const dead = await readDlq(pair!.dlqUrl);
    expect(dead.map((m) => m.Body)).toEqual([body]);

    // DLQ に移った後は、本体キューから再配信されない
    await waitForRedelivery();
    expect(await poll(pair!, handler)).toEqual([]);
    expect(await countMessages(pair!.queueUrl)).toBe(0);
    expect((await getOrder(tableName, 'P02'))?.amount).toEqual({ N: '1000' });
  });

  test('P-03 正常 1 件・不正 2 件で、不正な 2 件だけが元の本文のまま DLQ に移る', async () => {
    const okId = await sendMessage(JSON.stringify({ orderId: 'P03', amount: 1000 }));
    const invalidBodies = ['not-json', '{"orderId":"P03-invalid"}'];
    for (const body of invalidBodies) await sendMessage(body);

    const processed = await pollUntilDlqHas(pair!, handler, invalidBodies.length);

    const dead = await readDlq(pair!.dlqUrl);
    expect(dead.map((m) => m.Body).sort()).toEqual([...invalidBodies].sort());
    expect(processed.filter((r) => r.messageId === okId)).toHaveLength(1);
    expect((await getOrder(tableName, 'P03'))?.amount).toEqual({ N: '1000' });

    await waitForRedelivery();
    expect(await poll(pair!, handler)).toEqual([]);
    expect(await countMessages(pair!.queueUrl)).toBe(0);
    expect(await countMessages(pair!.dlqUrl)).toBe(invalidBodies.length);
  });
});
