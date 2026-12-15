import 'server-only';
import type { Pool,PoolClient } from 'pg';
import { performance } from 'node:perf_hooks';
import { migrationConnection } from './migrationConnection';
import { loadBootstrapArtifact,prepareBootstrap,type BootstrapPreparation } from './productionBootstrap';
import { inspectBootstrap } from './bootstrapVerification';
import type { DatabaseTarget } from '../../types/databaseSafety';

export type BootstrapTerminal='SUCCESS_COMMITTED'|'FAILED_ROLLED_BACK'|'UNKNOWN_COMMIT'|'REFUSED';
export interface BootstrapExecutionConfig {target:DatabaseTarget; preparation:BootstrapPreparation}
export type BootstrapStage='CONNECT'|'BEGIN'|'PREAMBLE'|'PRE_INSPECTION'|'BOOTSTRAP_SQL'|'POST_INSPECTION'|'VERIFICATION_CLASSIFICATION'|'COMMIT'|'ROLLBACK'|'POOL_END';
export interface BootstrapExecutionResult {
  status:BootstrapTerminal; verificationRequired:boolean;
  failureStage:BootstrapStage|null; validatedErrorCode:string|null; stageDurationMs:number|null;
}
export function bootstrapDurationMs(start:number,end=performance.now()):number {
  const delta=end-start;
  return Number.isFinite(delta)?Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,Math.round(delta))):0;
}
export function bootstrapErrorCode(error:unknown):string {
  try{const code=(error as {code?:unknown}|null)?.code;
    if(typeof code==='string'&&(/^[0-9A-Z]{5}$/.test(code)||['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(code)))return code;
  }catch{/* Never read or serialize arbitrary error contents. */}
  return 'UNCLASSIFIED';
}
/** Preserve transaction classification; the CLI still sets exit 3 on shutdown failure. */
export async function endBootstrapPool(pool:Pool):Promise<{failureStage:'POOL_END';validatedErrorCode:string;stageDurationMs:number}|null>{
  const started=performance.now();
  try{await pool.end();return null;}catch(error){
    return {failureStage:'POOL_END',validatedErrorCode:bootstrapErrorCode(error),
      stageDurationMs:bootstrapDurationMs(started)};
  }
}
/** Exact action/checksum/instance-bound acknowledgement. Never print this value. */
export async function bootstrapConfig(env:Readonly<Record<string,string|undefined>>):Promise<BootstrapExecutionConfig> {
  const {manifest}=await loadBootstrapArtifact();
  const id=env.DB_EXPECTED_INSTANCE_ID??'';
  if(env.PRODUCTION_BOOTSTRAP_WRITE_APPROVED!==`BOOTSTRAP_V4:${manifest.actions[0].sha256}:${id}`||!id||
    env.DATABASE_ENV!=='production'||env.DB_EXPECTED_DATABASE!=='neondb')throw Error('Bootstrap configuration refused');
  const preparation:BootstrapPreparation={environment:'production',database:'neondb',postgresMajor:18,instanceUuid:id,
    migratorPassword:env.BOOTSTRAP_MIGRATOR_PASSWORD??'',runtimePassword:env.BOOTSTRAP_RUNTIME_PASSWORD??'',
    operatorTargetConfirmed:env.BOOTSTRAP_TARGET_ACCEPTED==='CONFIRMED',uuidStoredOutsideRepository:env.BOOTSTRAP_UUID_STORED==='CONFIRMED',
    rolesReviewed:env.BOOTSTRAP_ROLES_ACCEPTED==='CONFIRMED',restoreCapabilityReviewed:env.BOOTSTRAP_RESTORE_ACCEPTED==='CONFIRMED',
    restorePointReviewed:env.BOOTSTRAP_RECOVERY_POINT_ACCEPTED==='CONFIRMED',forwardFixReviewed:env.BOOTSTRAP_RECOVERY_PROCEDURE_ACCEPTED==='CONFIRMED'};
  await prepareBootstrap(preparation);
  // Validate URL without acquiring a connection. No env file or implicit provider defaults.
  const u=new URL(env.DATABASE_DIRECT_URL??'');
  if(!['postgres:','postgresql:'].includes(u.protocol)||u.hostname.includes('-pooler')||!u.username||!u.password||decodeURIComponent(u.pathname.slice(1))!=='neondb')throw Error('Bootstrap configuration refused');
  return {target:{environment:'production',databaseName:'neondb',databaseInstanceId:id},preparation};
}
export function bootstrapPool(env:Readonly<Record<string,string|undefined>>) {return migrationConnection(env).pool;}
/** No retry, no public injection switches. Tests instrument the local pg boundary. */
export async function executeBootstrap(pool:Pool,config:BootstrapExecutionConfig):Promise<BootstrapExecutionResult> {
  let body:string,index:number;
  // PRE_EXECUTION_REFUSAL: only local preparation, target and artifact checks.
  // No pool.connect(), SQL, or database execution attempt has occurred here.
  try{
    const plan=await prepareBootstrap(config.preparation);
    if(config.target.environment!=='production'||config.target.databaseName!=='neondb'||config.target.databaseInstanceId!==config.preparation.instanceUuid)throw Error('Bootstrap target refused');
    const start='\nBEGIN;\n',end='\nCOMMIT;';
    if(!plan.sql.includes(start)||!plan.sql.endsWith(end+'\n'))throw Error('Bootstrap boundary refused');
    body=plan.sql.slice(plan.sql.indexOf(start)+start.length,plan.sql.lastIndexOf(end));
    const marker='CREATE SCHEMA sec_admin;';index=body.indexOf(marker);
    if(index<0)throw Error('Bootstrap boundary refused');
  }catch(error){return {status:'REFUSED',verificationRequired:false,failureStage:null,
    validatedErrorCode:bootstrapErrorCode(error),stageDurationMs:null};}
  // CONNECT_OR_LATER_EXECUTION: retain existing terminal/rollback semantics.
  let c:PoolClient|undefined;let commitSent=false,broken=false;
  let failureStage:BootstrapStage|null=null,validatedErrorCode:string|null=null,stageDurationMs:number|null=null;
  const step=async<T>(name:BootstrapStage,work:()=>Promise<T>|T):Promise<T>=>{
    const started=performance.now();try{return await work();}catch(error){
      if(failureStage===null){failureStage=name;validatedErrorCode=bootstrapErrorCode(error);
        stageDurationMs=bootstrapDurationMs(started);}throw error;
    }
  };
  const terminal=(status:BootstrapTerminal,verificationRequired:boolean):BootstrapExecutionResult=>
    ({status,verificationRequired,failureStage,validatedErrorCode,stageDurationMs});
  try{
    c=await step('CONNECT',()=>pool.connect());
    await step('BEGIN',()=>c!.query('BEGIN'));
    await step('PREAMBLE',()=>c!.query(body.slice(0,index)));
    await step('PRE_INSPECTION',async()=>{
      if((await inspectBootstrap(c!,config.target)).status!=='NOT_BOOTSTRAPPED')throw Error('Existing or partial bootstrap refused');
    });
    await step('BOOTSTRAP_SQL',()=>c!.query(body.slice(index)));
    const inspection=await step('POST_INSPECTION',()=>inspectBootstrap(c!,config.target));
    await step('VERIFICATION_CLASSIFICATION',()=>{
      if(inspection.status!=='VERIFIED')throw Error('Bootstrap verification refused');
    });
    commitSent=true;await step('COMMIT',()=>c!.query('COMMIT'));
    return terminal('SUCCESS_COMMITTED',true);
  }catch{
    if(commitSent){broken=true;return terminal('UNKNOWN_COMMIT',true);}
    if(c){try{await step('ROLLBACK',()=>c!.query('ROLLBACK'));}catch{broken=true;return terminal('UNKNOWN_COMMIT',true);}}
    return terminal('FAILED_ROLLED_BACK',false);
  }finally{c?.release(broken);}
}
