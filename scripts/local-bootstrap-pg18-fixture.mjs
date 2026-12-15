// Disposable test infrastructure only. No caller-supplied database endpoint.
import assert from 'node:assert/strict';
import { randomUUID,randomBytes } from 'node:crypto';
import { mkdtemp,rm,readFile,stat,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
import { lookup } from 'node:dns/promises';
import pg from 'pg';
import { validateTransport,execLocal,bounded,checkSignal,failure,isHarnessFailure } from './local-bootstrap-safety.mjs';
import { IMAGE,OWNER_LABEL,containerId,assertOwned,assertImageMetadata,assertImage,removeOwned,cleanupResources } from './local-bootstrap-resources.mjs';
import { exportPublicCertificate } from './local-bootstrap-certificate.mjs';

export async function createLocalPg18(env,{signal,onStage=()=>{},onContainer=()=>{},onTlsStep=()=>{},onImageStep=()=>{},...deps}={}){
  let stage='TLS_SETUP';
  const step=value=>{stage=value;onStage(value);};
  step('TLS_SETUP');
  const name='investment-supervised-'+randomUUID().replaceAll('-','');
  const token=randomBytes(32).toString('hex'),owner={name,token,id:null};
  const fs=deps.fs??{mkdtemp,rm,readFile,stat,writeFile},tempRoot=resolve(tmpdir());
  let dir,ca,tlsActive='NONE',tlsLastCompletedStep='NONE',tlsFailedStep='NONE';
  const tlsDone=()=>{tlsLastCompletedStep=tlsActive;tlsActive='NONE';onTlsStep({tlsLastCompletedStep,tlsFailedStep});};
  let imageActive='NONE',imagePrecheckLastCompletedStep='NONE',imagePrecheckFailedStep='NONE';
  const imageStep=(value,completed=false)=>{
    imageActive=value;if(completed){imagePrecheckLastCompletedStep=value;imageActive='NONE';onImageStep({imagePrecheckLastCompletedStep,imagePrecheckFailedStep});}
  };
  const execute=deps.exec??execLocal,pools=new Set();let endpoint,attempted=false,pool,idleFailure=false;
  const docker=args=>execute('docker',['--host',endpoint,...args],env);
  const work=args=>{checkSignal(signal);return docker(args);};
  const newPool=options=>{checkSignal(signal);const p=(deps.pool??(opts=>new pg.Pool(opts)))(options);pools.add(p);p.on?.('error',()=>{idleFailure=true;});return p;};
  const closePool=async p=>{await bounded(()=>p.end());pools.delete(p);};
  const cleanup=async()=>{
    const result=await cleanupResources({pools,applicable:{pools:pools.size>0,container:attempted,files:dir!==undefined},removeContainer:async()=>{if(attempted)await removeOwned(docker,owner);},removeFiles:async()=>{
      assert.ok(dirname(resolve(dir))===tempRoot&&basename(dir).startsWith('local-bootstrap-tls-'));
      await fs.rm(dir,{recursive:true,force:true});
    }});if(idleFailure)throw failure('CLEANUP',undefined,'FAILED',null,{resourceCleanup:result});return result;
  };
  try{
    tlsActive='TEMP_CREATE';dir=await fs.mkdtemp(join(tempRoot,'local-bootstrap-tls-'));ca=join(dir,'local-ca.pem');tlsDone();
    checkSignal(signal);
    step('DOCKER_TRANSPORT');
    const context=JSON.parse(await execute('docker',['context','inspect'],env));
    assert.equal(context.length,1);
    endpoint=validateTransport(context[0].Endpoints.docker.Host);
    if(endpoint.startsWith('unix:'))assert.ok((await fs.stat(endpoint.slice(7))).isSocket());
    step('IMAGE_PRECHECK');
    imageStep('IMMUTABLE_LOOKUP');const imageText=await work(['image','inspect',IMAGE]);imageStep('IMMUTABLE_LOOKUP',true);
    imageStep('INSPECT_PARSE');const imageRows=JSON.parse(imageText);imageStep('INSPECT_PARSE',true);
    imageStep('IMAGE_COUNT');assert.equal(imageRows.length,1);const image=imageRows[0];imageStep('IMAGE_COUNT',true);
    assertImageMetadata(image,imageStep);imageStep('COMPLETED',true);
    step('CONTAINER_CREATE');onContainer('ATTEMPTED_ID_UNPROVEN');
    attempted=true;
    // Self-signed certificate is created inside this unique container. Its public
    // certificate alone is copied out as trust anchor; no production TLS bypass.
    const id=await work(['run','--pull=never','-d','--name',name,'--label',`${OWNER_LABEL}=${token}`,
      '--publish','127.0.0.1::5432','--tmpfs','/var/lib/postgresql','--tmpfs','/local-tls',
      '-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_DB=neondb','--entrypoint','bash',
      IMAGE,'-ceu',
      'openssl req -x509 -newkey rsa:2048 -nodes -keyout /local-tls/server.key -out /local-tls/server.crt -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1,DNS:localhost >/dev/null 2>&1; chown postgres:postgres /local-tls/server.key; chmod 600 /local-tls/server.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/local-tls/server.crt -c ssl_key_file=/local-tls/server.key']);
    assert.ok(containerId(id));owner.id=id;onContainer('ID_RETURNED');step('CONTAINER_IDENTITY');
    const infoRows=JSON.parse(await work(['inspect',id]));assert.equal(infoRows.length,1);const info=infoRows[0];
    assertOwned(info,owner);assertImage(info,image); // Before readiness or any DB connection.
    onContainer('OWNERSHIP_PROVEN');step('POSTGRES_READINESS');
    let ready=false;
    const readinessStart=Date.now();
    for(let i=0;i<50&&Date.now()-readinessStart<30000;i++){checkSignal(signal);try{await work(['exec',id,'pg_isready','-U','postgres','-d','neondb']);ready=true;break;}catch{}await new Promise(r=>setTimeout(r,200));}
    assert.ok(ready,'Local PG18 unavailable');
    const ports=info.NetworkSettings.Ports['5432/tcp'];assert.equal(ports.length,1);assert.equal(ports[0].HostIp,'127.0.0.1');
    assert.equal(info.HostConfig.Tmpfs['/var/lib/postgresql']!==undefined,true);
    assert.equal(info.HostConfig.Tmpfs['/local-tls']!==undefined,true);
    assert.notEqual(info.HostConfig.NetworkMode,'host');
    step('TLS_SETUP');tlsActive='CERT_COPY';checkSignal(signal);
    await exportPublicCertificate(endpoint,id,ca,env,{...(deps.exec?{execute:deps.exec}:{}),write:(file,bytes,options)=>fs.writeFile(file,bytes,options)});tlsDone();
    tlsActive='TRUST_READ';const trust=await fs.readFile(ca,'utf8');tlsDone();
    const opts={host:'127.0.0.1',port:Number(ports[0].HostPort),database:'neondb',
      password:'local-disposable-only',ssl:{ca:trust,rejectUnauthorized:true},max:1,connectionTimeoutMillis:3000,query_timeout:15000};
    tlsActive='POOL_CREATE';pool=newPool({...opts,user:'postgres'});tlsDone();
    step('PG18_VERSION');
    assert.equal(Math.floor((await pool.query("SELECT current_setting('server_version_num')::int AS version")).rows[0].version/10000),18);
    checkSignal(signal);
    // Fixture provisioning is confined to this newly owned container.
    step('FIXTURE_PROVISIONING');
    await pool.query(`CREATE ROLE neon_superuser NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB;
      CREATE ROLE neon_service NOLOGIN INHERIT;
      CREATE ROLE neondb_owner LOGIN NOSUPERUSER CREATEROLE CREATEDB INHERIT NOREPLICATION NOBYPASSRLS;
      GRANT neon_superuser TO neondb_owner,neon_service WITH INHERIT TRUE, SET TRUE;
      ALTER DATABASE neondb OWNER TO neondb_owner;
      GRANT CONNECT,CREATE,TEMPORARY ON DATABASE neondb TO neon_superuser;
      CREATE ROLE sec_preflight_ro LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
      GRANT CONNECT ON DATABASE neondb TO sec_preflight_ro;
      GRANT sec_preflight_ro TO neondb_owner WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
      ALTER ROLE sec_preflight_ro SET default_transaction_read_only=on;
      REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO PUBLIC;`);
    await closePool(pool);pool=newPool({...opts,user:'neondb_owner'});
    return {target:{host:opts.host,port:opts.port,database:'neondb',user:'neondb_owner'},ca,opts,pool,cleanup,newPool,closePool,
      async proof(){
        step('LOCAL_TARGET_PREFLIGHT');
        checkSignal(signal);
        const client=await pool.connect();let proofFailure;
        try{
          checkSignal(signal);await client.query('BEGIN READ ONLY');
          checkSignal(signal);const r=(await client.query(`SELECT current_database() AS database,current_user AS "user",session_user AS session,
            current_setting('server_version_num')::int AS version,current_setting('transaction_read_only') AS "readOnly",
            r.rolsuper,r.rolcreaterole,r.rolcreatedb,r.rolinherit,current_setting('createrole_self_grant') AS self_grant,
            pg_get_userbyid(d.datdba) AS owner FROM pg_roles r CROSS JOIN pg_database d WHERE r.rolname=current_user AND d.datname=current_database()`)).rows[0];
          assert.equal(r.rolsuper,false);assert.equal(r.rolcreaterole,true);assert.equal(r.rolcreatedb,true);
          assert.equal(r.rolinherit,true);assert.equal(r.self_grant,'');assert.equal(r.owner,'neondb_owner');
          step('BLANK_STATE_PREFLIGHT');checkSignal(signal);const absence=(await client.query(`SELECT
            (SELECT count(*) FROM pg_namespace WHERE nspname IN ('sec_admin','sec_app'))::int AS schemas,
            (SELECT count(*) FROM pg_roles WHERE rolname IN ('investment_dashboard_migrator','investment_dashboard_runtime'))::int AS roles`)).rows[0];
          assert.deepEqual(absence,{schemas:0,roles:0});
          return {...r,containerOwned:true,loopbackBinding:true,tmpfs:true,
            resolved:(await lookup(opts.host,{all:true})).map(x=>x.address),tlsAuthorized:client.connection.stream.authorized===true};
        }catch(error){proofFailure=failure(stage,error);throw proofFailure;
        }finally{try{await client.query('ROLLBACK');}catch(error){throw failure(proofFailure?.metadata.harnessStage??'CLEANUP',proofFailure??error,'FAILED');}finally{client.release();}}
      }};
  }catch(error){
    if(stage==='IMAGE_PRECHECK'){
      imagePrecheckFailedStep=imageActive==='NONE'?'UNKNOWN':imageActive;
      try{onImageStep({imagePrecheckLastCompletedStep,imagePrecheckFailedStep});}catch{}
    }
    if(tlsActive!=='NONE'||stage==='TLS_SETUP'){
      tlsFailedStep=tlsActive==='NONE'?'UNKNOWN':tlsActive;
      // A reporting callback must never prevent owned-resource cleanup.
      try{onTlsStep({tlsLastCompletedStep,tlsFailedStep});}catch{}
    }
    let result;
    try{result=await cleanup();}catch(cleanupError){
      const evidence=isHarnessFailure(cleanupError)&&cleanupError.resourceCleanup?{fixtureCleanup:cleanupError.resourceCleanup}:{};
      throw failure(stage,error,'FAILED',null,evidence);
    }
    throw failure(stage,error,'OK',null,{fixtureCleanup:result});
  }
}
