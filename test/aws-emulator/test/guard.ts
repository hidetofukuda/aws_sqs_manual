import { request } from 'node:https';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const ENDPOINT = 'https://127.0.0.1:9297';
const STATE_DIR = join(homedir(), '.aws', 'emulator', '9297');
const REGION = 'us-east-1';

/** 実 AWS につながる可能性がある環境変数の状態を、すべて列挙する */
const findProblems = (env: NodeJS.ProcessEnv): string[] => {
  const problems: string[] = [];
  const expectValue = (name: string, expected: string) => {
    if (env[name] !== expected) problems.push(`${name} が ${expected} ではない`);
  };

  expectValue('AWS_ENDPOINT_URL', ENDPOINT);
  expectValue('AWS_REGION', REGION);
  for (const [name, file] of [
    ['AWS_SHARED_CREDENTIALS_FILE', 'emulator_credentials'],
    ['AWS_CONFIG_FILE', 'config'],
    ['NODE_EXTRA_CA_CERTS', 'ca.pem'],
  ]) {
    if (resolve(env[name] ?? '') !== join(STATE_DIR, file)) {
      problems.push(`${name} がエミュレーターの ${file} を指していない`);
    }
  }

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
    const req = request(`${ENDPOINT}/__admin/health`, { timeout: 5_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolveBody(body.trim()));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });

/** Jest の globalSetup。ここで例外を投げると、テストは 1 件も実行されない */
export default async function guard(): Promise<void> {
  const problems = findProblems(process.env);
  if (problems.length > 0) {
    throw new Error(
      `接続先がローカルのエミュレーターではないため中止しました。emulator.sh run を通して実行してください。\n- ${problems.join('\n- ')}`,
    );
  }
  const health = await fetchHealth().catch((err: Error) => `接続失敗: ${err.message}`);
  if (health !== 'ok') {
    throw new Error(`エミュレーターが応答しないため中止しました（${health}）`);
  }
}
