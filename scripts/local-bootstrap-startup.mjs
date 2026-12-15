import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
export const OPERATOR_ROOT=fileURLToPath(new URL('../',import.meta.url));
// Fail before child startup: the operator and its artifacts also use repo-relative paths.
export function assertOperatorCwd(cwd=process.cwd()){
  if(resolve(cwd)!==resolve(OPERATOR_ROOT))throw new Error('Operator startup refused');
}
export function operatorChildArguments(){
  return ['node_modules/tsx/dist/cli.mjs','--import','./scripts/test-server-only.mjs','--test',
    'lib/services/secBootstrapSupervisorOperator.test.ts'];
}
