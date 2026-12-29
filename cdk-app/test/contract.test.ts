import { ContractViolationError, type OrderCreatedV1, parseOrderCreatedV1 } from '../contracts';

const valid = (): OrderCreatedV1 => ({
  schemaVersion: '1',
  eventId: 'evt-1',
  eventType: 'order.created',
  occurredAt: '2026-12-29T09:00:00Z',
  source: 'test',
  correlationId: 'corr-1',
  data: { orderId: 'O-1', amount: 1000 },
});

const violationsOf = (body: string): string[] => {
  try {
    parseOrderCreatedV1(body);
  } catch (err) {
    if (err instanceof ContractViolationError) return err.violations;
    throw err;
  }
  throw new Error('契約違反になりませんでした');
};

describe('order.created v1', () => {
  test('K-01 契約どおりの本文は、そのまま読める', () => {
    expect(parseOrderCreatedV1(JSON.stringify(valid()))).toEqual(valid());
  });

  test('K-02 知らない項目が増えても読める（互換性のある変更は v1 のまま）', () => {
    const body = { ...valid(), extra: 'x', data: { ...valid().data, note: 'y' } };
    expect(parseOrderCreatedV1(JSON.stringify(body))).toMatchObject(valid());
  });

  test.each<[string, string, unknown, string]>([
    ['K-03', '旧形式（封筒なし）', { orderId: 'O-1', amount: 1000 }, "(root): must have required property 'schemaVersion'"],
    ['K-04', 'schemaVersion が 2', { ...valid(), schemaVersion: '2' }, '/schemaVersion: must be equal to constant'],
    ['K-05', 'schemaVersion が数値', { ...valid(), schemaVersion: 1 }, '/schemaVersion: must be equal to constant'],
    ['K-06', '別の eventType', { ...valid(), eventType: 'order.cancelled' }, '/eventType: must be equal to constant'],
    ['K-07', 'eventId が空', { ...valid(), eventId: '' }, '/eventId: must NOT have fewer than 1 characters'],
    ['K-08', 'occurredAt が日時でない', { ...valid(), occurredAt: '2026/12/29' }, '/occurredAt: must match format "date-time"'],
    ['K-09', 'amount が文字列', { ...valid(), data: { orderId: 'O-1', amount: '1000' } }, '/data/amount: must be number'],
    ['K-10', 'orderId が数値', { ...valid(), data: { orderId: 1, amount: 1000 } }, '/data/orderId: must be string'],
    ['K-11', '本文が null', null, '(root): must be object'],
  ])('%s %s は契約違反', (_no, _title, body, expected) => {
    expect(violationsOf(JSON.stringify(body))).toContain(expected);
  });

  test('K-12 JSON でない本文は契約違反', () => {
    expect(violationsOf('not-json')).toEqual(['(root): not JSON']);
  });

  test('K-13 違反はまとめて返る', () => {
    const { correlationId, ...rest } = valid();
    expect(violationsOf(JSON.stringify({ ...rest, data: { amount: 'x' } }))).toEqual(
      expect.arrayContaining([
        "(root): must have required property 'correlationId'",
        "/data: must have required property 'orderId'",
        '/data/amount: must be number',
      ]),
    );
  });
});
