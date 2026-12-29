import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import orderCreatedV1Schema from './order-created.v1.schema.json';

/** order.created v1。形は order-created.v1.schema.json が正で、この型はそれに合わせて書いている */
export interface OrderCreatedV1 {
  schemaVersion: '1';
  eventId: string;
  eventType: 'order.created';
  occurredAt: string;
  source: string;
  correlationId: string;
  data: {
    orderId: string;
    amount: number;
  };
}

/** 本文が契約に合わない。再試行しても直らない */
export class ContractViolationError extends Error {
  constructor(
    message: string,
    readonly violations: string[],
  ) {
    super(message);
    this.name = 'ContractViolationError';
  }
}

// スキーマのコンパイルは重いので、モジュールの読み込み時に 1 回だけ行う
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv, ['date-time']);
const validateOrderCreatedV1 = ajv.compile<OrderCreatedV1>(orderCreatedV1Schema);

/**
 * SQS メッセージの本文（JSON 文字列）を order.created v1 として読み、契約に合うか検証する。
 *
 * @throws ContractViolationError JSON でない、または契約に合わない場合
 */
export const parseOrderCreatedV1 = (body: string): OrderCreatedV1 => {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new ContractViolationError('Body is not JSON', ['(root): not JSON']);
  }
  if (!validateOrderCreatedV1(value)) {
    const violations = (validateOrderCreatedV1.errors ?? []).map(
      (e) => `${e.instancePath || '(root)'}: ${e.message}`,
    );
    throw new ContractViolationError('Body does not match order.created v1', violations);
  }
  return value;
};
