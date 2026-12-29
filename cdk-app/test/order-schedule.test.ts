import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { parseOrderCreatedV1 } from '../contracts';
import { AppStack } from '../lib/app-stack';
import { devConfig, prdConfig, type EnvConfig } from '../lib/config';

const synth = (config: EnvConfig): Template => {
  // Lambda のバンドル（esbuild）は不要なので省く
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new AppStack(app, 'App', { config, env: { account: config.account, region: config.region } });
  return Template.fromStack(stack);
};

/** Scheduler が実行時に行う置き換えを、テスト用の値で再現する */
const render = (input: string, values: { scheduledTime: string; executionId: string }): string =>
  input
    .replaceAll('<aws.scheduler.scheduled-time>', values.scheduledTime)
    .replaceAll('<aws.scheduler.execution-id>', values.executionId);

describe('注文スケジュール（Scheduler → SQS）', () => {
  const template = synth(devConfig);
  const [schedule] = Object.values(template.findResources('AWS::Scheduler::Schedule'));
  const input: string = schedule.Properties.Target.Input;

  test('S-01 dev では ingest キューに送るスケジュールが 1 つある', () => {
    template.resourceCountIs('AWS::Scheduler::Schedule', 1);
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: 'dev-order-schedule',
      ScheduleExpression: devConfig.orderSchedule!.expression,
      State: 'ENABLED',
      Target: {
        Arn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^IngestQueue'), 'Arn'] },
        DeadLetterConfig: { Arn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^OrderScheduleDlq'), 'Arn'] } },
        RetryPolicy: { MaximumRetryAttempts: 10, MaximumEventAgeInSeconds: 3600 },
      },
    });
  });

  test('S-02 置き換え後の Input は order.created v1 の契約を満たす', () => {
    const body = render(input, { scheduledTime: '2026-12-29T09:00:00Z', executionId: 'exec-1' });
    expect(parseOrderCreatedV1(body)).toEqual({
      schemaVersion: '1',
      eventId: 'dev-order-schedule:2026-12-29T09:00:00Z',
      eventType: 'order.created',
      occurredAt: '2026-12-29T09:00:00Z',
      source: 'order-scheduler',
      correlationId: 'exec-1',
      data: { orderId: 'dev-order-schedule:2026-12-29T09:00:00Z', amount: devConfig.orderSchedule!.amount },
    });
  });

  test('S-03 再試行（execution-id だけ変わる）でも eventId と orderId は変わらない', () => {
    const first = parseOrderCreatedV1(render(input, { scheduledTime: '2026-12-29T09:00:00Z', executionId: 'a' }));
    const retry = parseOrderCreatedV1(render(input, { scheduledTime: '2026-12-29T09:00:00Z', executionId: 'b' }));
    const next = parseOrderCreatedV1(render(input, { scheduledTime: '2026-12-29T10:00:00Z', executionId: 'c' }));

    expect(retry.eventId).toBe(first.eventId);
    expect(retry.data.orderId).toBe(first.data.orderId);
    expect(next.eventId).not.toBe(first.eventId);
    expect(next.data.orderId).not.toBe(first.data.orderId);
  });

  test('S-04 Scheduler のロールは SQS への送信だけが許可されている', () => {
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy', {
        Properties: { PolicyName: Match.stringLikeRegexp('^SchedulerRoleForTarget') },
      }),
    );
    expect(policies).toHaveLength(1);

    // 文の分け方は cdk.json の minimizePolicies で変わるので、許可の中身だけを比べる
    type Statement = { Effect: string; Action: string | string[]; Resource: unknown };
    const statements: Statement[] = policies[0].Properties.PolicyDocument.Statement;
    expect(statements.every((s) => s.Effect === 'Allow')).toBe(true);
    expect([...new Set(statements.flatMap((s) => s.Action))]).toEqual(['sqs:SendMessage']);
    const resources = statements
      .flatMap((s) => s.Resource)
      .map((r) => (r as { 'Fn::GetAtt': [string, string] })['Fn::GetAtt'][0]);
    expect(resources).toEqual([
      expect.stringMatching(/^IngestQueue/),
      expect.stringMatching(/^OrderScheduleDlq/),
    ]);
  });

  test('S-05 orderSchedule を設定しない環境（prd）にはスケジュールを作らない', () => {
    expect(prdConfig.orderSchedule).toBeUndefined();
    synth(prdConfig).resourceCountIs('AWS::Scheduler::Schedule', 0);
  });
});
