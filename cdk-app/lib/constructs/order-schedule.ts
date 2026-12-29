import { Duration, Validations } from 'aws-cdk-lib';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as targets from 'aws-cdk-lib/aws-scheduler-targets';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { OrderCreatedV1 } from '../../contracts';

export const ORDER_SCHEDULE_SOURCE = 'order-scheduler';

/**
 * Scheduler が送る order.created v1 の雛形。<aws.scheduler.*> は実行のたびに Scheduler が置き換える。
 *
 * - eventId / orderId は予定時刻から作る。予定時刻は再試行しても変わらないので、送り直しが同じイベントになる
 * - execution-id は試行ごとに変わるので、冪等キーには使わず correlationId（追跡用）にだけ使う
 */
export const orderCreatedV1Template = (scheduleName: string, amount: number): OrderCreatedV1 => {
  const scheduledTime = scheduler.ContextAttribute.scheduledTime;
  return {
    schemaVersion: '1',
    eventId: `${scheduleName}:${scheduledTime}`,
    eventType: 'order.created',
    occurredAt: scheduledTime,
    source: ORDER_SCHEDULE_SOURCE,
    correlationId: scheduler.ContextAttribute.executionId,
    data: {
      orderId: `${scheduleName}:${scheduledTime}`,
      amount,
    },
  };
};

export interface OrderScheduleProps {
  scheduleName: string;
  /** EventBridge Scheduler の式（例: rate(1 hour)） */
  expression: string;
  amount: number;
  /** 送信先。ingest キュー */
  queue: sqs.IQueue;
}

/** 定期的に order.created v1 を SQS へ送る EventBridge Scheduler のスケジュール */
export class OrderSchedule extends Construct {
  public readonly schedule: scheduler.Schedule;
  /** Scheduler が SQS へ送れなかったイベントの置き場所。ingest の DLQ とは中身の形が違うので分ける */
  public readonly dlq: sqs.Queue;

  constructor(scope: Construct, id: string, props: OrderScheduleProps) {
    super(scope, id);

    this.dlq = new sqs.Queue(this, 'Dlq', {
      queueName: `${props.scheduleName}-dlq`,
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    Validations.of(this.dlq).acknowledge({
      id: 'AwsSolutions-SQS3',
      reason: 'This queue is itself the DLQ of the schedule.',
    });

    this.schedule = new scheduler.Schedule(this, 'Schedule', {
      scheduleName: props.scheduleName,
      description: 'Sends order.created v1 to the ingest queue',
      schedule: scheduler.ScheduleExpression.expression(props.expression),
      // 送信先のロール（sqs:SendMessage のみ）は SqsSendMessage が作る
      target: new targets.SqsSendMessage(props.queue, {
        input: scheduler.ScheduleTargetInput.fromObject(
          orderCreatedV1Template(props.scheduleName, props.amount),
        ),
        deadLetterQueue: this.dlq,
        // 既定は 185 回・24 時間。1 時間ごとの注文なら、次の回までに届かなければ諦めて DLQ で調べる
        retryAttempts: 10,
        maxEventAge: Duration.hours(1),
      }),
    });
  }
}
