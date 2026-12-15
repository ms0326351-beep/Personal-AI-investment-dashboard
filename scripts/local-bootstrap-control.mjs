// Invocation-local filesystem transfer, not authenticated/tamper-proof IPC.
import { mkdtemp,open,rm } from 'node:fs/promises';
import { bounded } from './local-bootstrap-safety.mjs';
import { tmpdir } from 'node:os';
import { join,resolve,dirname,basename } from 'node:path';
const owned=new WeakMap();
export async function createResultControl(){
  const root=resolve(tmpdir()),dir=await mkdtemp(join(root,'local-operator-control-'));
  if(dirname(resolve(dir))!==root||!basename(dir).startsWith('local-operator-control-'))throw Error('Invalid control directory');
  const control=Object.freeze({dir,abortFile:join(dir,'abort')});
  owned.set(control,join(dir,'result.json'));return control;
}
export async function readControlEvidence(control,{openFile=open}={}){
  const file=owned.get(control);if(!file)return {reason:'RESULT_READ_FAILED'};
  let handle,text,reason='NONE';
  try{
    handle=await openFile(file,'r');const bytes=Buffer.alloc(4097);let length=0;
    // Handle short reads too; never parse an arbitrary prefix of a larger file.
    while(length<bytes.length){const r=await handle.read(bytes,length,bytes.length-length,null);
      if(!Number.isInteger(r.bytesRead)||r.bytesRead<0||r.bytesRead>bytes.length-length)throw Error('Invalid read');
      if(r.bytesRead===0)break;length+=r.bytesRead;
    }
    if(length===0)reason='RESULT_ZERO_BYTE';
    else if(length>4096)reason='RESULT_OVERSIZED';
    else text=bytes.subarray(0,length).toString('utf8');
  }catch(error){let missing=false;try{missing=!handle&&error?.code==='ENOENT';}catch{}
    reason=missing?'RESULT_MISSING':'RESULT_READ_FAILED';text=undefined;
  }finally{try{await handle?.close();}catch{if(reason==='NONE')reason='RESULT_READ_FAILED';text=undefined;}}
  return {text,reason};
}
export async function readControlResult(control,options){return (await readControlEvidence(control,options)).text;}
export function controlLifecycleFinished(childRequested,capture){
  if(!childRequested)return true;
  if(capture?.reaping==='NOT_PROVEN')return false;
  return capture?.closeProven===true||capture?.spawnFailedProven===true;
}
export async function cleanupResultControl(control,{childRequested=false,capture,removeDir=rm}={}){
  if(!control)return 'NOT_REQUIRED';
  if(!owned.has(control))return 'FAILED';
  if(!controlLifecycleFinished(childRequested,capture))return 'PRESERVED_UNREAPED';
  const dir=resolve(control.dir),root=resolve(tmpdir());
  if(dirname(dir)!==root||!basename(dir).startsWith('local-operator-control-'))return 'FAILED';
  try{await bounded(()=>removeDir(dir,{recursive:true,force:true}));return 'REMOVED';}catch{return 'FAILED';}
}
