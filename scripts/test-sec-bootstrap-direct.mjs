// Legacy direct-runner coverage only. NOT the isolated supervisor acceptance entry.
// Requires its own separate local execution review/authorization.
import { spawnSync } from 'node:child_process';
import { cleanEnvironment } from './local-bootstrap-operator.mjs';
const result=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs','--import','./scripts/test-server-only.mjs','--test',
  'lib/services/secBootstrapOperator.test.ts'],{stdio:['ignore','pipe','pipe'],timeout:180000,
  env:{...cleanEnvironment(process.env),NODE_ENV:'test',SEC_PROVISIONING_LOCAL:'1'}});
console.log(JSON.stringify({legacyDirectStatus:result.status===0?'PASS':'FAIL'}));process.exitCode=result.status??1;
