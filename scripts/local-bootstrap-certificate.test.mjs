import test from 'node:test';
import assert from 'node:assert/strict';
import {rootCertificates} from 'node:tls';
import {X509Certificate} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join,dirname,resolve} from 'node:path';
import {captureCertificate,exportPublicCertificate,CERTIFICATE_MAX_BYTES} from './local-bootstrap-certificate.mjs';
const host='npipe:////./pipe/dockerDesktopLinuxEngine',id='a'.repeat(64),destination=join(tmpdir(),'local-bootstrap-tls-unit','local-ca.pem');
const certificate=Buffer.from(rootCertificates[0].trimEnd()+'\n');
const run=(output,extra={})=>exportPublicCertificate(host,id,destination,{}, {execute:async()=>output,write:async()=>{},...extra});
test('public certificate uses exact host/owned-ID argv without shell and preserves bytes',async()=>{
  let written;
  await exportPublicCertificate(host,id,destination,{}, {execute:async(file,args,env)=>{
    assert.equal(file,'docker');assert.deepEqual(args,['--host',host,'exec',id,'cat','/local-tls/server.crt']);assert.deepEqual(env,{});return certificate;
  },write:async(path,bytes,options)=>{assert.equal(path,resolve(destination));written=bytes;assert.deepEqual(options,{flag:'wx',mode:0o600});}});
  assert.deepEqual(written,certificate);assert.ok(new X509Certificate(written));
});
for(const [name,output] of [['empty',Buffer.alloc(0)],['oversized',Buffer.alloc(CERTIFICATE_MAX_BYTES+1)],['truncated',certificate.subarray(0,certificate.length-25)],['invalid-x509','-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'],['private-key','-----BEGIN PRIVATE KEY-----\nPRIVATE\n-----END PRIVATE KEY-----'],['multiple-certificates',Buffer.concat([certificate,certificate])],['trailing-payload',Buffer.concat([certificate,Buffer.from('PRIVATE_PAYLOAD')])],['invalid-type',{}]])
  test('certificate rejects '+name+' before host write',async()=>{
    let writes=0;await assert.rejects(run(output,{write:async()=>{writes++;}}),error=>!JSON.stringify(error).includes('PRIVATE'));
    assert.equal(writes,0);
  });
test('capture uses strict bounded Buffer output, timeout, argv and no shell',async()=>{
  const out=await captureCertificate('docker',['--host',host,'exec',id,'cat','/local-tls/server.crt'],{}, {exec:(file,args,options,done)=>{
    assert.equal(file,'docker');assert.equal(options.encoding,'buffer');assert.equal(options.maxBuffer,CERTIFICATE_MAX_BYTES);assert.equal(options.timeout,15000);assert.equal(options.windowsHide,true);assert.equal(options.shell,undefined);
    done(null,certificate);
  }});assert.deepEqual(out,certificate);
});
for(const code of ['ERR_CHILD_PROCESS_STDIO_MAXBUFFER','ETIMEDOUT','ENOENT',1])test('capture failure rejects partial stdout without raw error / '+code,async()=>{
  await assert.rejects(captureCertificate('docker',[],{}, {exec:(_file,_args,_opts,done)=>done({code,message:'PRIVATE_STDERR',stack:'PRIVATE_STACK'},certificate.subarray(0,25))}),error=>!JSON.stringify(error).includes('PRIVATE'));
});
test('storage failure is sanitized and does not retry',async()=>{
  let calls=0;await assert.rejects(run(certificate,{write:async()=>{calls++;throw Object.assign(Error('PRIVATE_PATH'),{code:'EACCES'});}}),error=>!JSON.stringify(error).includes('PRIVATE'));
  assert.equal(calls,1);
});
for(const patch of [{host:'tcp://remote:2375'},{id:'guessed-name'},{destination:join(tmpdir(),'outside-ca.pem')}])test('export refuses unsafe target before execute',async()=>{
  let calls=0;await assert.rejects(exportPublicCertificate(patch.host??host,patch.id??id,patch.destination??destination,{}, {execute:async()=>{calls++;return certificate;},write:async()=>{}}));assert.equal(calls,0);
});
test('public certificate temp-file round trip is exclusive and locally cleaned',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'local-bootstrap-tls-export-test-'));assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
  try{
    const file=join(dir,'local-ca.pem');await exportPublicCertificate(host,id,file,{}, {execute:async()=>certificate});assert.deepEqual(await readFile(file),certificate);
    await assert.rejects(exportPublicCertificate(host,id,file,{}, {execute:async()=>certificate}));assert.deepEqual(await readFile(file),certificate);
  }finally{await rm(dir,{recursive:true,force:true});}
});
