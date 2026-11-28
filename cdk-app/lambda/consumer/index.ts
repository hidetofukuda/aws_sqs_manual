import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';

// SQS からメッセージを受け取り、Hello World とメッセージ本文をログに出すだけのハンドラー。
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  console.log('Hello World');

  for (const record of event.Records) {
    console.log(`messageId=${record.messageId} body=${record.body}`);
  }

  // 失敗したメッセージはないので空で返す（reportBatchItemFailures を有効にしているため、この形で返す）
  return { batchItemFailures: [] };
};
