import { randomBytes } from 'node:crypto';
import {
  CreateRoleCommand,
  DeleteRoleCommand,
  DeleteRolePolicyCommand,
  IAMClient,
  PutRolePolicyCommand,
} from '@aws-sdk/client-iam';
import { CreateScheduleCommand, DeleteScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import type { SQSRecord } from 'aws-lambda';
import { orderCreatedV1Template } from '../../../cdk-app/lib/constructs/order-schedule';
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
  poll,
  type QueuePair,
  sqs,
} from './helpers';

const iam = new IAMClient({});
const scheduler = new SchedulerClient({});

/** Scheduler の at() は分単位。少なくとも 5 秒先の、次の分ちょうどを返す（秒なし、UTC） */
const nextMinute = (): Date => {
  const at = new Date(Date.now() + 5_000);
  at.setUTCSeconds(0, 0);
  at.setUTCMinutes(at.getUTCMinutes() + 1);
  return at;
};

/** Scheduler が送ったメッセージが届くまで poll() を続ける */
const pollUntilReceived = async (pair: QueuePair, handler: Handler, timeoutMs: number): Promise<SQSRecord[]> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const records = await poll(pair, handler);
    if (records.length > 0) return records;
  }
  throw new Error(`${timeoutMs / 1000} 秒以内にスケジュールからメッセージが届きませんでした`);
};

describe('Scheduler → SQS → ハンドラー → DynamoDB', () => {
  const name = `emu-order-schedule-${randomBytes(4).toString('hex')}`;
  const amount = 1000;
  let tableName: string;
  let handler: Handler;
  let pair: QueuePair;
  let roleArn: string;
  let logs: LogEntry[];

  beforeAll(async () => {
    tableName = await createOrderTable();
    handler = loadHandler(tableName);
    pair = await createQueuePair();

    // CDK の SqsSendMessage が作るロールと同じく、本体キューへの送信だけを許可する
    const { Role } = await iam.send(
      new CreateRoleCommand({
        RoleName: name,
        AssumeRolePolicyDocument: JSON.stringify({
          Version: '2012-10-17',
          Statement: [{ Effect: 'Allow', Principal: { Service: 'scheduler.amazonaws.com' }, Action: 'sts:AssumeRole' }],
        }),
      }),
    );
    roleArn = Role!.Arn!;
    await iam.send(
      new PutRolePolicyCommand({
        RoleName: name,
        PolicyName: 'send',
        PolicyDocument: JSON.stringify({
          Version: '2012-10-17',
          Statement: [{ Effect: 'Allow', Action: 'sqs:SendMessage', Resource: pair.queueArn }],
        }),
      }),
    );
  });

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await scheduler.send(new DeleteScheduleCommand({ Name: name })).catch(() => undefined);
    await iam.send(new DeleteRolePolicyCommand({ RoleName: name, PolicyName: 'send' })).catch(() => undefined);
    await iam.send(new DeleteRoleCommand({ RoleName: name })).catch(() => undefined);
    if (pair) await deleteQueuePair(pair);
    if (tableName) await deleteTable(tableName);
    for (const client of [dynamodb, sqs, iam, scheduler]) client.destroy();
  });

  test(
    'E-01 スケジュールが送った order.created v1 が保存され、同じ本文の送り直しは成功扱いになる',
    async () => {
      const at = nextMinute();
      const atText = at.toISOString().slice(0, 19); // 実行時間+1分を設定
      const scheduledTime = `${atText}Z`;
      await scheduler.send(
        new CreateScheduleCommand({
          Name: name,
          ScheduleExpression: `at(${atText})`,
          FlexibleTimeWindow: { Mode: 'OFF' },
          Target: {
            Arn: pair.queueArn,
            RoleArn: roleArn,
            // CDK のスタック（OrderSchedule）と同じ雛形を使う
            Input: JSON.stringify(orderCreatedV1Template(name, amount)),
          },
        }),
      );

      const [record, ...rest] = await pollUntilReceived(pair, handler, 90_000);
      expect(rest).toEqual([]);

      // 置き換え後の本文が、契約と eventId / orderId の作り方どおりになっている
      const expectedId = `${name}:${scheduledTime}`;
      const body = JSON.parse(record.body);
      expect(body).toEqual({
        schemaVersion: '1',
        eventId: expectedId,
        eventType: 'order.created',
        occurredAt: scheduledTime,
        source: 'order-scheduler',
        correlationId: expect.stringMatching(/^(?!<aws\.scheduler)./),
        data: { orderId: expectedId, amount },
      });
      const saved = await getOrder(tableName, expectedId);
      expect(saved).toMatchObject({
        amount: { N: String(amount) },
        eventId: { S: expectedId },
        correlationId: { S: body.correlationId },
        messageId: { S: record.messageId },
      });

      // Scheduler の再試行の代わりに、同じ本文を別メッセージとして送り直す
      const { MessageId: resentId } = await sqs.send(
        new SendMessageCommand({ QueueUrl: pair.queueUrl, MessageBody: record.body }),
      );
      const [resent] = await pollUntilReceived(pair, handler, 10_000);
      expect(resent.messageId).toBe(resentId);
      expect(logs).toContainEqual(
        expect.objectContaining({ msg: 'already processed', messageId: resentId, eventId: expectedId }),
      );
      expect(await getOrder(tableName, expectedId)).toEqual(saved);
      expect(await countMessages(pair.queueUrl)).toBe(0);
      expect(await countMessages(pair.dlqUrl)).toBe(0);
    },
    150_000,
  );
});
