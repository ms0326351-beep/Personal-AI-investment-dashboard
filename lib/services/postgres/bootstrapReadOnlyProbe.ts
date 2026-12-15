import 'server-only';
import { performance } from 'node:perf_hooks';
import type { PoolClient } from 'pg';
import { migrationConnection } from './migrationConnection';
import { inspectBootstrap } from './bootstrapVerification';

export const probeStages=[
  'CONFIGURATION','CONNECT','BEGIN_READ_ONLY','IDENTITY','CAPABILITIES',
  'BOOTSTRAP_INSPECTION','ROLLBACK','POOL_END',
] as const;
type Stage=typeof probeStages[number];
export const probeEnvironmentKeys=[
  'DATABASE_DIRECT_URL','DATABASE_ENV','DB_EXPECTED_DATABASE','DB_EXPECTED_INSTANCE_ID',
  'PRODUCTION_BOOTSTRAP_WRITE_APPROVED','BOOTSTRAP_MIGRATOR_PASSWORD','BOOTSTRAP_RUNTIME_PASSWORD',
  'BOOTSTRAP_TARGET_ACCEPTED','BOOTSTRAP_UUID_STORED','BOOTSTRAP_ROLES_ACCEPTED',
  'BOOTSTRAP_RESTORE_ACCEPTED','BOOTSTRAP_RECOVERY_POINT_ACCEPTED','BOOTSTRAP_RECOVERY_PROCEDURE_ACCEPTED',
] as const;
const forbiddenKeys=probeEnvironmentKeys.slice(4,7);
const stageTimeouts:Record<Stage,number>={CONFIGURATION:2000,CONNECT:11000,BEGIN_READ_ONLY:16000,
  IDENTITY:16000,CAPABILITIES:16000,BOOTSTRAP_INSPECTION:45000,ROLLBACK:6000,POOL_END:6000};

export interface BootstrapProbeResult {
  overallStatus:'PASS'|'FAIL';
  failedStage:Stage|null;
  stages:Record<Stage,{status:'PASS'|'FAIL'|'NOT_RUN';durationMs:number}>;
  validatedErrorCode:string|null;
  bootstrapInspection:'NOT_RUN'|'NOT_BOOTSTRAPPED'|'UNEXPECTED_STATE';
  cleanupCompleted:boolean;
}
export interface BootstrapProbeDependencies {
  connection:typeof migrationConnection;
  inspect:typeof inspectBootstrap;
  // Dependency-only test seam. No environment/CLI timeout override.
  timeoutMs?:number;
}
const realDependencies:BootstrapProbeDependencies={connection:migrationConnection,inspect:inspectBootstrap};

export function sanitizedProbeErrorCode(error:unknown):string {
  try{
    const code=(error as {code?:unknown}|null)?.code;
    if(typeof code==='string'&&(/^[0-9A-Z]{5}$/.test(code)||
      ['ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(code)))return code;
  }catch{/* Never serialize arbitrary error objects or access messages. */}
  return 'UNCLASSIFIED';
}

/** Isolated operator tooling. No write runner/configuration, SQL artifact execution,
 * environment-file loading, retries, raw error logging, or returned database record contents. */
export async function runBootstrapReadOnlyProbe(
  env:NodeJS.ProcessEnv,
  options:{explicitReadOnly:boolean},
  deps:BootstrapProbeDependencies=realDependencies,
):Promise<BootstrapProbeResult>{
  const result:BootstrapProbeResult={overallStatus:'FAIL',failedStage:null,
    stages:Object.fromEntries(probeStages.map(s=>[s,{status:'NOT_RUN',durationMs:0}])) as BootstrapProbeResult['stages'],
    validatedErrorCode:null,bootstrapInspection:'NOT_RUN',cleanupCompleted:false};
  let connection:ReturnType<typeof migrationConnection>|undefined,client:PoolClient|undefined;
  let activeStage:Stage='CONFIGURATION',connectAbandoned=false,cleanupOk=true;
  const fail=(stage:Stage,error:unknown)=>{
    result.stages[stage].status='FAIL';
    if(result.failedStage===null){result.failedStage=stage;result.validatedErrorCode=sanitizedProbeErrorCode(error);}
  };
  const stage=async<T>(name:Stage,work:()=>Promise<T>|T):Promise<T>=>{
    activeStage=name;const started=performance.now();let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const value=await Promise.race([Promise.resolve().then(work),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(Object.assign(new Error(),{code:'ETIMEDOUT'})),deps.timeoutMs??stageTimeouts[name]);
      })]);
      if(result.stages[name].status!=='FAIL')result.stages[name].status='PASS';return value;
    }catch(error){fail(name,error);throw error;}
    finally{if(timer)clearTimeout(timer);result.stages[name].durationMs=Math.max(0,Math.round(performance.now()-started));}
  };
  try{
    await stage('CONFIGURATION',()=>{
      if(!options.explicitReadOnly||forbiddenKeys.some(k=>env[k]!==undefined)||
        env.DATABASE_ENV!=='production'||env.DB_EXPECTED_DATABASE!=='neondb'||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(env.DB_EXPECTED_INSTANCE_ID??''))throw new Error();
      connection=deps.connection(env);
      connection.pool.on('error',error=>fail(activeStage,error));
      if(connection.target.environment!=='production'||connection.target.databaseName!=='neondb'||connection.mode!=='direct')throw new Error();
    });
    await stage('CONNECT',async()=>{
      const acquired=await connection!.pool.connect();
      // A late connection must not leak after the bounded CONNECT stage expires.
      if(connectAbandoned){acquired.release(true);return;}
      client=acquired;client.on('error',error=>fail(activeStage,error));
    });
    await stage('BEGIN_READ_ONLY',async()=>{
      await client!.query('BEGIN READ ONLY');
      if((await client!.query('SHOW transaction_read_only')).rows[0]?.transaction_read_only!=='on')throw new Error();
    });
    await stage('IDENTITY',async()=>{
      const row=(await client!.query(`SELECT current_database() AS database,current_user AS operator,session_user AS session,
        current_setting('server_version_num')::integer AS version,current_setting('transaction_read_only') AS read_only`)).rows[0];
      if(!row||row.database!=='neondb'||row.operator!=='neondb_owner'||row.session!==row.operator||
        row.version<180000||row.version>=190000||row.read_only!=='on')throw new Error();
    });
    await stage('CAPABILITIES',async()=>{
      const row=(await client!.query(`SELECT r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolinherit,
        pg_get_userbyid(d.datdba)=current_user AS database_owner,
        has_database_privilege(current_user,d.oid,'CREATE') AS database_create,
        pg_has_role(current_user,'pg_database_owner','USAGE') AS owner_usage,
        pg_has_role(current_user,'pg_database_owner','SET') AS owner_set,
        current_setting('createrole_self_grant') AS self_grant,
        (SELECT count(*)::int FROM pg_namespace WHERE nspname IN ('sec_admin','sec_app')) AS schemas,
        (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('investment_dashboard_migrator','investment_dashboard_runtime')) AS roles
        FROM pg_roles r CROSS JOIN pg_database d WHERE r.rolname=current_user AND d.datname=current_database()`)).rows[0];
      if(!row||row.rolsuper||!row.rolcreaterole||!row.rolcreatedb||!row.rolinherit||!row.database_owner||
        !row.database_create||!row.owner_usage||!row.owner_set||row.self_grant!==''||row.schemas!==0||row.roles!==0)throw new Error();
    });
    await stage('BOOTSTRAP_INSPECTION',async()=>{
      const inspection=await deps.inspect(client!,connection!.target);
      result.bootstrapInspection=inspection.status==='NOT_BOOTSTRAPPED'?'NOT_BOOTSTRAPPED':'UNEXPECTED_STATE';
      if(result.bootstrapInspection!=='NOT_BOOTSTRAPPED')throw new Error();
    });
  }catch{/* First failure was captured by its stage, without raw errors. */}
  finally{
    connectAbandoned=true;
    if(client){
      const acquired=client;
      try{await stage('ROLLBACK',()=>acquired.query('ROLLBACK'));}catch{cleanupOk=false;}
      finally{try{acquired.release(true);}catch(error){cleanupOk=false;fail('ROLLBACK',error);}}
    }
    if(connection){try{await stage('POOL_END',()=>connection!.pool.end());}catch{cleanupOk=false;}}
    for(const key of probeEnvironmentKeys){try{delete env[key];if(env[key]!==undefined)throw new Error();}
      catch(error){cleanupOk=false;fail('CONFIGURATION',error);}}
    result.cleanupCompleted=cleanupOk;
    result.overallStatus=result.failedStage===null&&cleanupOk?'PASS':'FAIL';
  }
  return result;
}
