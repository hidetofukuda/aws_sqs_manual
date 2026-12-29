// 接続設定。画面から入力し、live-config.local.json に保存する（.gitignore 済み）。
// 認証情報そのものは保存しない。AWS_PROFILE と同じく「どのプロファイルを使うか」だけを持つ。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LiveConfig {
  /** ~/.aws/config のプロファイル名（SSO のプロファイルも可） */
  profile: string;
  region: string;
  /** 接続先として想定しているアカウント ID。違うアカウントにつながったら止める */
  expectedAccountId: string;
  /** 対象にするキュー名の前方一致（例: dev-） */
  queuePrefix: string;
  /** false の間は、削除・戻す・送信のボタンを無効にする */
  allowWrite: boolean;
}

export interface Connection {
  accountId: string;
  arn: string;
  checkedAt: Date;
}

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'live-config.local.json');

const defaults: LiveConfig = {
  profile: process.env.AWS_PROFILE ?? '',
  region: process.env.AWS_REGION ?? 'ap-northeast-1',
  expectedAccountId: '',
  queuePrefix: 'dev-',
  allowWrite: false,
};

const load = (): LiveConfig => {
  if (!existsSync(file)) return { ...defaults };
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<LiveConfig>;
    // 書き込み許可は再起動したら必ず OFF に戻す
    return { ...defaults, ...saved, allowWrite: false };
  } catch {
    return { ...defaults };
  }
};

let config = load();
let connection: Connection | undefined;

export const getConfig = (): LiveConfig => config;
export const getConnection = (): Connection | undefined => connection;
export const setConnection = (c: Connection | undefined): void => {
  connection = c;
};

export const saveConfig = (next: LiveConfig): void => {
  config = next;
  connection = undefined;
  const { allowWrite: _ignored, ...persisted } = next;
  writeFileSync(file, JSON.stringify(persisted, null, 2) + '\n');
};

export interface ValidationError {
  field: keyof LiveConfig;
  message: string;
}

export const validate = (c: LiveConfig): ValidationError[] => {
  const errors: ValidationError[] = [];
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(c.region)) {
    errors.push({ field: 'region', message: 'リージョンの形式が正しくありません（例: ap-northeast-1）' });
  }
  if (c.expectedAccountId && !/^\d{12}$/.test(c.expectedAccountId)) {
    errors.push({ field: 'expectedAccountId', message: 'アカウント ID は 12 桁の数字です' });
  }
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(c.queuePrefix)) {
    errors.push({ field: 'queuePrefix', message: 'キュー名の接頭辞を入力してください（英数字・-・_ のみ）' });
  }
  if (c.profile && !/^[A-Za-z0-9_.@+=-]{1,128}$/.test(c.profile)) {
    errors.push({ field: 'profile', message: 'プロファイル名に使えない文字が含まれています' });
  }
  return errors;
};
