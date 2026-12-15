// Explicit diagnostic only. Never imports bootstrap execution/configuration.
import { runBootstrapReadOnlyProbe } from '../lib/services/postgres/bootstrapReadOnlyProbe';

async function main(){
  const result=await runBootstrapReadOnlyProbe(process.env,{
    explicitReadOnly:process.argv.length===3&&process.argv[2]==='--read-only',
  });
  console.log(JSON.stringify(result));
  process.exitCode=result.overallStatus==='PASS'?0:1;
}
void main();
