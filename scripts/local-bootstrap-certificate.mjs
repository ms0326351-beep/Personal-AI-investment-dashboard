// Disposable local TLS public certificate only. Never read/export server.key.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {resolve,dirname,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {validateTransport,failure} from './local-bootstrap-safety.mjs';

export const CERTIFICATE_MAX_BYTES=8192;
// Unlike the general CLI helper, retain exact bytes and reject overflow; never
// accept a truncated prefix, trim output, use a shell, or fall back to docker cp.
export function captureCertificate(file,args,env,{exec=execFile}={}){
  return new Promise((resolve,reject)=>exec(file,args,{env,encoding:'buffer',timeout:15000,maxBuffer:CERTIFICATE_MAX_BYTES,windowsHide:true},(error,stdout)=>{
    if(error)reject(failure('TLS_SETUP',error));else resolve(stdout);
  }));
}
export async function exportPublicCertificate(host,id,destination,env,{execute=captureCertificate,write=writeFile}={}){
  try{
    validateTransport(host);assert.match(id,/^[a-f0-9]{64}$/);
    const file=resolve(destination),dir=dirname(file);
    assert.equal(basename(file),'local-ca.pem');assert.equal(dirname(dir),resolve(tmpdir()));assert.ok(basename(dir).startsWith('local-bootstrap-tls-'));
    const output=await execute('docker',['--host',host,'exec',id,'cat','/local-tls/server.crt'],env);
    assert.ok(Buffer.isBuffer(output)||typeof output==='string');
    const bytes=Buffer.isBuffer(output)?Buffer.from(output):Buffer.from(output,'utf8');
    assert.ok(bytes.length>0&&bytes.length<=CERTIFICATE_MAX_BYTES);
    const pem=bytes.toString('utf8');
    assert.match(pem,/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----(?:\r?\n)?$/);
    const der=Buffer.from(pem.split(/\r?\n/).slice(1,-(pem.endsWith('\n')?2:1)).join(''),'base64');
    const certificate=new X509Certificate(bytes);
    assert.ok(certificate.raw.equals(der)); // No trailing DER or ignored payload.
    await write(file,bytes,{flag:'wx',mode:0o600});
  }catch(error){throw failure('TLS_SETUP',error);}
}
