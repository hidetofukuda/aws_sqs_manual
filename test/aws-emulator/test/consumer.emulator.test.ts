import { DynamoDBClient, ProvisionedThroughputExceededException } from '@aws-sdk/client-dynamodb';
import {
  captureLogs,
  createOrderTable,
  deleteTable,
  dynamodb,
  getOrder,
  type Handler,
  loadHandler,
  type LogEntry,
  makeRecord,
  sleep,
  sqs,
} from './helpers';

const order = (orderId: unknown, amount: unknown): string => JSON.stringify({ orderId, amount });

describe('ハンドラー + DynamoDB', () => {
  let tableName: string;
  let handler: Handler;
  let logs: LogEntry[];

  beforeAll(async () => {
    tableName = await createOrderTable();
    handler = loadHandler(tableName);
  });

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    if (tableName) await deleteTable(tableName);
    dynamodb.destroy();
    sqs.destroy();
  });

  test('C-01 新規の注文が保存される', async () => {
    const record = makeRecord(order('C01', 1000));
    const before = Date.now();

    await expect(handler({ Records: [record] })).resolves.toEqual({ batchItemFailures: [] });

    const item = await getOrder(tableName, 'C01');
    expect(item).toEqual({
      pk: { S: 'ORDER#C01' },
      amount: { N: '1000' },
      messageId: { S: record.messageId },
      createdAt: { S: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) },
    });
    const createdAt = Date.parse(item!.createdAt.S!);
    expect(createdAt).toBeGreaterThanOrEqual(before);
    expect(createdAt).toBeLessThanOrEqual(Date.now());
  });

  test('C-02 別メッセージの重複注文は失敗になり、既存の amount は変わらない', async () => {
    const first = makeRecord(order('C02', 1000));
    const duplicate = makeRecord(order('C02', 9999));
    await expect(handler({ Records: [first] })).resolves.toEqual({ batchItemFailures: [] });

    await expect(handler({ Records: [duplicate] })).resolves.toEqual({
      batchItemFailures: [{ itemIdentifier: duplicate.messageId }],
    });

    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'ERROR', reason: 'DUPLICATE_ORDER', messageId: duplicate.messageId }),
    );
    const item = await getOrder(tableName, 'C02');
    expect(item?.amount).toEqual({ N: '1000' });
    expect(item?.messageId).toEqual({ S: first.messageId });
  });

  test('C-03 同じ messageId の再配信は成功扱いで、項目は変わらない', async () => {
    const record = makeRecord(order('C03', 1000));
    await expect(handler({ Records: [record] })).resolves.toEqual({ batchItemFailures: [] });
    const saved = await getOrder(tableName, 'C03');
    expect(saved).toBeDefined();

    await sleep(10); // 上書きされていれば createdAt が変わるように、時刻をずらす
    const redelivered = { ...record, attributes: { ...record.attributes, ApproximateReceiveCount: '2' } };
    await expect(handler({ Records: [redelivered] })).resolves.toEqual({ batchItemFailures: [] });

    expect(await getOrder(tableName, 'C03')).toEqual(saved);
    expect(logs).toContainEqual(
      expect.objectContaining({ msg: 'already written by this message', messageId: record.messageId }),
    );
  });

  test.each([
    ['C-04', 'JSON でない', 'not-json', undefined],
    ['C-05', 'amount なし', JSON.stringify({ orderId: 'C05' }), 'C05'],
    ['C-06', 'amount が文字列', order('C06', '1000'), 'C06'],
    ['C-07', 'orderId が数値', order(7007, 1000), '7007'],
    ['C-08', '本文が null', 'null', undefined],
  ])('%s %s は失敗になる', async (_no, _title, body, orderId) => {
    const record = makeRecord(body);

    await expect(handler({ Records: [record] })).resolves.toEqual({
      batchItemFailures: [{ itemIdentifier: record.messageId }],
    });

    expect(logs).toEqual([
      expect.objectContaining({ level: 'ERROR', reason: 'PROCESSING_ERROR', messageId: record.messageId }),
    ]);
    if (orderId) expect(await getOrder(tableName, orderId)).toBeUndefined();
  });

  test('C-09 混在バッチで、不正と重複の ID だけが返る', async () => {
    await expect(handler({ Records: [makeRecord(order('C09-dup', 1000))] })).resolves.toEqual({
      batchItemFailures: [],
    });
    const ok1 = makeRecord(order('C09-1', 100));
    const invalid = makeRecord('not-json');
    const duplicate = makeRecord(order('C09-dup', 9999));
    const ok2 = makeRecord(order('C09-2', 200));

    const { batchItemFailures } = await handler({ Records: [ok1, invalid, duplicate, ok2] });

    expect(batchItemFailures.map((f) => f.itemIdentifier).sort()).toEqual(
      [invalid.messageId, duplicate.messageId].sort(),
    );
    expect((await getOrder(tableName, 'C09-1'))?.amount).toEqual({ N: '100' });
    expect((await getOrder(tableName, 'C09-2'))?.amount).toEqual({ N: '200' });
    expect((await getOrder(tableName, 'C09-dup'))?.amount).toEqual({ N: '1000' });
  });

  test('C-10 スロットリングは失敗になり、再処理で保存される', async () => {
    const record = makeRecord(order('C10', 1000));
    // エミュレーターでスロットリングを起こす代わりに、SDK の応答を 1 回だけ差し替える
    const send = jest.spyOn(DynamoDBClient.prototype, 'send').mockImplementationOnce(async () => {
      throw new ProvisionedThroughputExceededException({ message: 'throttled by test', $metadata: {} });
    });

    await expect(handler({ Records: [record] })).resolves.toEqual({
      batchItemFailures: [{ itemIdentifier: record.messageId }],
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(logs).toContainEqual(
      expect.objectContaining({ level: 'ERROR', reason: 'PROCESSING_ERROR', messageId: record.messageId }),
    );
    expect(await getOrder(tableName, 'C10')).toBeUndefined();

    await expect(handler({ Records: [record] })).resolves.toEqual({ batchItemFailures: [] });
    expect((await getOrder(tableName, 'C10'))?.amount).toEqual({ N: '1000' });
  });
});
