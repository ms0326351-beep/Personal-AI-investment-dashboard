// Deterministic startup regression preload, never used by the real operator entry.
import { registerHooks,syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import net from 'node:net';
import tls from 'node:tls';
import pg from 'pg';
import { appendFileSync } from 'node:fs';
import { dirname,basename,resolve,join } from 'node:path';
import { tmpdir } from 'node:os';
// Allow node:test to create its test worker; block boundaries inside that worker.
if(process.env.NODE_TEST_CONTEXT){
  // Fixed test milestones only, separate from the strict real result contract.
  const stages=new Set(['PRELOAD_READY','MODULE_LOADED','CALLBACK_ENTERED','ASYNC_IMPORT_LOADED','GATE_ACCEPTED','FIXTURE_BLOCKED','REPORT_REACHED','REPORT_WRITTEN','IMPORT_BLOCKED']);
  const evidence=process.env.LOCAL_OPERATOR_STARTUP_EVIDENCE_FILE;
  const record=stage=>{
    if(!stages.has(stage)||!evidence)throw new Error('Startup evidence refused');
    const dir=dirname(resolve(evidence));
    if(dirname(dir)!==resolve(tmpdir())||!basename(dir).startsWith('local-operator-control-')||resolve(evidence)!==join(dir,'startup-evidence'))throw new Error('Startup evidence refused');
    appendFileSync(evidence,stage+'\n',{mode:0o600});
  };
  globalThis.__localBootstrapStartupRecord=record;
  const deny=()=>{throw new Error('Startup boundary blocked');};
  for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])childProcess[key]=deny;
  net.Socket.prototype.connect=deny;net.connect=deny;net.createConnection=deny;tls.connect=deny;
  pg.Client.prototype.connect=deny;pg.Pool.prototype.connect=deny;
  syncBuiltinESMExports();
  if(process.env.LOCAL_OPERATOR_STARTUP_MARKER_MISSING!=='1')process.env.LOCAL_OPERATOR_STARTUP_BOUNDARIES='BLOCKED';
  record('PRELOAD_READY');
  if(process.env.LOCAL_OPERATOR_STARTUP_IMPORT_FAILURE==='1')registerHooks({resolve(specifier,context,next){
    if(specifier.endsWith('/postgres/bootstrapVerification')){record('IMPORT_BLOCKED');throw new Error('Startup import blocked');}
    return next(specifier,context);
  }});
}
