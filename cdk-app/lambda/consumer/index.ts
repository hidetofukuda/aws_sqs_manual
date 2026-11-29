import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  PutItemCommand,
} from '@aws-sdk/client-dynamodb';
import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';

// クライアントはハンドラーの外で作り、ウォームスタート時に再利用する
const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME!;

/** SQS メッセージ本文として受け取る注文データ */
interface OrderMessage {
  /** 注文 ID。DynamoDB のキー（pk = ORDER#<orderId>）になる */
  orderId: string;
  /** 金額 */
  amount: number;
}

/**
 * SQS メッセージの本文（JSON）を注文データに変換し、形式を検証する。
 *
 * @param record - SQS から受け取った 1 件分のメッセージ。`record.body` に JSON 文字列が入っている
 * @returns 検証済みの注文データ
 * @throws 本文が JSON でない、または orderId(string) / amount(number) が無い場合。
 *         呼び出し元で失敗として扱われ、再配信 → DLQ の対象になる
 */
const parseOrder = (record: SQSRecord): OrderMessage => {
  const body = JSON.parse(record.body);
  if (typeof body?.orderId !== 'string' || typeof body?.amount !== 'number') {
    throw new Error('Invalid message: orderId(string) and amount(number) are required');
  }
  return { orderId: body.orderId, amount: body.amount };
};

/**
 * 注文を DynamoDB に条件付きで書き込む。
 * 同じ pk の項目がまだ無いときだけ書き込み、既にあれば ConditionalCheckFailedException になる。
 * ただし既存項目が同じメッセージ（再配信）で書かれたものなら、成功として扱う。
 *
 * @param order - parseOrder で検証済みの注文データ
 * @param record - 元の SQS メッセージ。messageId を項目に保存し、再配信かどうかの判定に使う
 * @throws 別メッセージによる重複注文（ConditionalCheckFailedException）や DynamoDB のエラー
 */
const writeOrder = async (order: OrderMessage, record: SQSRecord): Promise<void> => {
  try {
    await client.send(
      new PutItemCommand({
        TableName: TABLE_NAME,
        Item: {
          pk: { S: `ORDER#${order.orderId}` },
          amount: { N: String(order.amount) },
          messageId: { S: record.messageId },
          createdAt: { S: new Date().toISOString() },
        },
        // 条件: 同じ pk の項目がまだ存在しないときだけ書き込む
        ConditionExpression: 'attribute_not_exists(pk)',
        // 条件に失敗したとき、既存の項目を例外に含めて返してもらう
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (err) {
    // 同じメッセージの再配信（前回は書き込めたが、その後に失敗した等）なら成功扱いにする
    if (err instanceof ConditionalCheckFailedException && err.Item?.messageId?.S === record.messageId) {
      console.log(JSON.stringify({ level: 'INFO', msg: 'already written by this message', messageId: record.messageId }));
      return;
    }
    throw err;
  }
};

/**
 * Lambda のエントリーポイント。SQS から届いたメッセージを 1 件ずつ処理する。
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
    try {
      const order = parseOrder(record);
      await writeOrder(order, record);
      console.log(JSON.stringify({ level: 'INFO', msg: 'written', messageId: record.messageId, orderId: order.orderId }));
    } catch (err) {
      const reason = err instanceof ConditionalCheckFailedException ? 'DUPLICATE_ORDER' : 'PROCESSING_ERROR';
      console.error(
        JSON.stringify({
          level: 'ERROR',
          reason,
          messageId: record.messageId,
          receiveCount: record.attributes.ApproximateReceiveCount,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      // 失敗したメッセージだけを SQS に返す。これが再配信 → DLQ 移動のきっかけになる
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};