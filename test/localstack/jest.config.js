const path = require('node:path');

// このフォルダーには node_modules を置かず、cdk-app のものを使う
const cdkApp = path.resolve(__dirname, '../../cdk-app');
const fromCdkApp = (name) => require.resolve(name, { paths: [cdkApp] });

module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/**/*.localstack.test.ts'],
  modulePaths: [path.join(cdkApp, 'node_modules')],
  transform: {
    // .swcrc が無いので、TypeScript であることを明示する
    '^.+\\.ts$': [fromCdkApp('@swc/jest'), { jsc: { parser: { syntax: 'typescript' }, target: 'es2022' } }],
  },
  // 接続先がローカルでなければ、ここで例外になりテストは 1 件も走らない
  globalSetup: '<rootDir>/test/guard.ts',
  testTimeout: 60_000,
};
