import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb';
import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import { ContractViolationError, type OrderCreatedV1, parseOrderCreatedV1 } from '../../contracts';

// クライアントはハンドラーの外で作り、ウォームスタート時に再利用する
const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME!;

/**
 * 注文を DynamoDB に条件付きで書き込む。
 * 同じ pk の項目がまだ無いときだけ書き込み、既にあれば ConditionalCheckFailedException になる。
 * ただし既存項目が同じ eventId で書かれたもの（SQS の再配信や、送信元の送り直し）なら、処理済みとして成功扱いにする。
 * SQS の messageId は送り直すと変わるので、冪等キーには使わない（ADR-0003）。
 *
 * @returns 今回書き込んだら 'written'、同じイベントで書き込み済みなら 'already-processed'
 * @throws 別イベントによる重複注文（ConditionalCheckFailedException）や DynamoDB のエラー
 */
const writeOrder = async (event: OrderCreatedV1, record: SQSRecord): Promise<'written' | 'already-processed'> => {
  try {
    await client.send(
      new PutItemCommand({
        TableName: TABLE_NAME,
        Item: {
          pk: { S: `ORDER#${event.data.orderId}` },
          amount: { N: String(event.data.amount) },
          eventId: { S: event.eventId },
          correlationId: { S: event.correlationId },
          source: { S: event.source },
          occurredAt: { S: event.occurredAt },
          // 調査用。冪等性の判定には使わない
          messageId: { S: record.messageId },
          createdAt: { S: new Date().toISOString() },
        },
        // 条件: 同じ pk の項目がまだ存在しないときだけ書き込む
        ConditionExpression: 'attribute_not_exists(pk)',
        // 条件に失敗したとき、既存の項目を例外に含めて返してもらう
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return 'written';
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException && err.Item?.eventId?.S === event.eventId) {
      return 'already-processed';
    }
    throw err;
  }
};

const reasonOf = (err: unknown): string => {
  if (err instanceof ContractViolationError) return 'CONTRACT_VIOLATION';
  if (err instanceof ConditionalCheckFailedException) return 'DUPLICATE_ORDER';
  return 'PROCESSING_ERROR';
};

/**
 * Lambda のエントリーポイント。SQS から届いた order.created v1 を 1 件ずつ処理する。
 * 失敗したメッセージの ID だけを batchItemFailures で返し、成功分は SQS から削除させる
 * （イベントソースで reportBatchItemFailures: true を有効にしている前提）。
 *
 * @param event - SQS イベント。`event.Records` に最大 batchSize（10）件のメッセージが入っている
 * @returns 失敗したメッセージの ID 一覧。空なら全件成功。
 *          ここに入ったメッセージは再配信され、maxReceiveCount を超えると DLQ に移る
 */
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: SQSBatchItemFailure[] = [];

  for (const record of event.Records) {
    let order: OrderCreatedV1 | undefined;
    try {
      order = parseOrderCreatedV1(record.body);
      const result = await writeOrder(order, record);
      console.log(
        JSON.stringify({
          level: 'INFO',
          msg: result === 'written' ? 'written' : 'already processed',
          messageId: record.messageId,
          eventId: order.eventId,
          correlationId: order.correlationId,
          orderId: order.data.orderId,
        }),
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'ERROR',
          reason: reasonOf(err),
          messageId: record.messageId,
          eventId: order?.eventId,
          correlationId: order?.correlationId,
          receiveCount: record.attributes.ApproximateReceiveCount,
          error: err instanceof Error ? err.message : String(err),
          violations: err instanceof ContractViolationError ? err.violations : undefined,
        }),
      );
      // 失敗したメッセージだけを SQS に返す。これが再配信 → DLQ 移動のきっかけになる
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};
