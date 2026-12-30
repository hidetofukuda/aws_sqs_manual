import { get } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const ENDPOINT = 'http://127.0.0.1:4566';
const STATE_DIR = join(homedir(), '.aws', 'localstack');
const REGION = 'us-east-1';
/** テストで使うサービス。localstack.sh の SERVICES と合わせる */
const SERVICES = ['sqs', 'dynamodb', 'scheduler', 'iam', 'sts'];

/** 実 AWS につながる可能性がある環境変数の状態を、すべて列挙する */
const findProblems = (env: NodeJS.ProcessEnv): string[] => {
  const problems: string[] = [];
  const expectValue = (name: string, expected: string) => {
    if (env[name] !== expected) problems.push(`${name} が ${expected} ではない`);
  };
  const expectFile = (name: string, file: string) => {
    if (resolve(env[name] ?? '') !== join(STATE_DIR, file)) {
      problems.push(`${name} が ${join(STATE_DIR, file)} を指していない`);
    }
  };

  expectValue('AWS_ENDPOINT_URL', ENDPOINT);
  expectValue('AWS_REGION', REGION);
  expectFile('AWS_SHARED_CREDENTIALS_FILE', 'credentials');
  expectFile('AWS_CONFIG_FILE', 'config');

  // 値は秘密情報の可能性があるので、名前だけを出す
  const forbidden = [
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'AWS_PROFILE',
    'AWS_DEFAULT_PROFILE',
    'AWS_IGNORE_CONFIGURED_ENDPOINT_URLS',
  ];
  for (const name of Object.keys(env)) {
    if (forbidden.includes(name) || name.startsWith('AWS_ENDPOINT_URL_')) {
      problems.push(`${name} が設定されている`);
    }
  }
  return problems;
};

const fetchHealth = (): Promise<string> =>
  new Promise((resolveBody, reject) => {
    const req = get(`${ENDPOINT}/_localstack/health`, { timeout: 5_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolveBody(body));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });

/** 使えないサービスを返す。すべて使えれば空 */
const notReadyServices = async (): Promise<string[]> => {
  const { services } = JSON.parse(await fetchHealth()) as { services: Record<string, string> };
  return SERVICES.filter((s) => !['available', 'running'].includes(services[s]));
};

/** Jest の globalSetup。ここで例外を投げると、テストは 1 件も実行されない */
export default async function guard(): Promise<void> {
  const problems = findProblems(process.env);
  if (problems.length > 0) {
    throw new Error(
      `接続先がローカルの LocalStack ではないため中止しました。localstack.sh run を通して実行してください。\n- ${problems.join('\n- ')}`,
    );
  }
  let notReady: string[];
  try {
    notReady = await notReadyServices();
  } catch (err) {
    throw new Error(`LocalStack に接続できないため中止しました（${(err as Error).message}）`);
  }
  if (notReady.length > 0) {
    throw new Error(`LocalStack が使える状態でないため中止しました（使えないサービス: ${notReady.join(', ')}）`);
  }
}
