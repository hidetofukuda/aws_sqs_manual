import { RemovalPolicy } from 'aws-cdk-lib';

/**
 * デプロイ先のアカウント ID を環境変数から読む。公開リポジトリに実際の ID を書かないため。
 * 未設定のときはダミーの ID になり、synth とテストはできるが、デプロイは CDK が
 * 「認証情報のアカウントと違う」として止める。
 */
const accountFromEnv = (name: string, placeholder: string): string => process.env[name] || placeholder;

export interface EnvConfig {
  stageName: 'dev' | 'prd' | 'emu';
  account: string;
  region: string;
  removalPolicy: RemovalPolicy;
  lambdaMemoryMb: number;
  maxReceiveCount: number;
  lambdaMaxConcurrency: number;
  /** 定期的に注文イベント（order.created v1）を ingest キューへ送る。省略するとスケジュールを作らない */
  orderSchedule?: {
    /** EventBridge Scheduler の式（例: rate(1 hour)、cron(0 9 * * ? *)） */
    expression: string;
    /** 送る注文の金額 */
    amount: number;
  };
}

export const devConfig: EnvConfig = {
  stageName: 'dev',
  account: accountFromEnv('DEV_ACCOUNT_ID', '111111111111'),
  region: 'ap-northeast-1',
  removalPolicy: RemovalPolicy.DESTROY,
  lambdaMemoryMb: 256,
  maxReceiveCount: 3,
  lambdaMaxConcurrency: 2,
  orderSchedule: { expression: 'rate(1 hour)', amount: 1000 },
};

export const emuConfig: EnvConfig = {
  stageName: 'emu',
  account: '000000000000',
  region: 'us-east-1',
  removalPolicy: RemovalPolicy.DESTROY,
  lambdaMemoryMb: 256,
  maxReceiveCount: 3,
  lambdaMaxConcurrency: 2,
  orderSchedule: { expression: 'rate(1 hour)', amount: 1000 },
};

export const prdConfig: EnvConfig = {
  stageName: 'prd',
  account: accountFromEnv('PRD_ACCOUNT_ID', '222222222222'),
  region: 'ap-northeast-1',
  removalPolicy: RemovalPolicy.RETAIN,
  lambdaMemoryMb: 512,
  maxReceiveCount: 5,
  lambdaMaxConcurrency: 10,
};