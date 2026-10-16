// Dedicated local PG18 only. Never inherits database/cloud credentials or loads env files.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const name='investment-raw-pg-'+randomUUID().replaceAll('-',''),marker=randomUUID();
const docker=args=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:45000}).trim();
let created=false;
try{
  docker(['version','--format','{{.Server.Version}}']);
  docker(['run','--pull=never','-d','--name',name,'--label','investment-dashboard.slice=raw-retention',
    '--publish','127.0.0.1::5432','--tmpfs','/var/lib/postgresql',
    '-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=sec_raw_test',
    'postgres:18@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722']);created=true;
  let ready=false;
  for(let i=0;i<40;i++){try{docker(['exec',name,'pg_isready','-U','postgres','-d','sec_raw_test']);ready=true;break;}catch{}await new Promise(r=>setTimeout(r,500));}
  if(!ready)throw Error();
  docker(['exec',name,'psql','-U','postgres','-d','sec_raw_test','-v','ON_ERROR_STOP=1','-c',
    `CREATE TABLE public.sec_raw_test_marker(marker text PRIMARY KEY); INSERT INTO public.sec_raw_test_marker VALUES ('${marker}');`]);
  const binding=docker(['port',name,'5432/tcp']);if(!/^127\.0\.0\.1:\d+$/.test(binding))throw Error();
  const child=spawn(process.execPath,['node_modules/tsx/dist/cli.mjs','--import','./scripts/test-server-only.mjs','--test','lib/services/secRawPostgres.test.ts'],
    {stdio:'inherit',env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,
      LOCALAPPDATA:process.env.LOCALAPPDATA,SEC_RAW_PG_ENABLED:'1',SEC_RAW_PG_PORT:binding.split(':')[1],SEC_RAW_PG_MARKER:marker}});
  const timer=setTimeout(()=>child.kill(),120000);
  try{process.exitCode=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',c=>resolve(c??1));});}finally{clearTimeout(timer);}
}catch{console.error('Disposable PG18 raw retention validation BLOCKED/FAILED; no external database used.');process.exitCode=1;}
finally{if(created){try{docker(['rm','-f',name]);console.log('Dedicated raw retention container/tmpfs removed.');}catch{console.error('Dedicated raw retention cleanup failed.');process.exitCode=1;}}}
