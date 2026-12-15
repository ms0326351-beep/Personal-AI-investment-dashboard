import assert from 'node:assert/strict';
import { bounded,CLEANUP_MS,failure } from './local-bootstrap-safety.mjs';
export const IMMUTABLE_IMAGE_REF='postgres@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722';
export const IMAGE=IMMUTABLE_IMAGE_REF; // Compatibility alias; never a mutable tag.
export const OWNER_LABEL='investment-dashboard.invocation';
export const containerId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function assertOwned(info,owner){
  assert.ok(containerId(info?.Id)&&(!owner.id||info.Id===owner.id));
  assert.ok(info.Name==='/'+owner.name&&info.Config?.Labels?.[OWNER_LABEL]===owner.token);
}
export function assertImageMetadata(image,onStep=()=>{}){
  onStep('IMAGE_ID',false);
  assert.ok(/^sha256:[a-f0-9]{64}$/.test(image?.Id??''));
  onStep('IMAGE_ID',true);onStep('REPODIGEST',false);
  const digest=IMAGE.split('@')[1];
  assert.ok(image.RepoDigests?.some(ref=>['postgres@'+digest,'docker.io/library/postgres@'+digest].includes(ref)));
  onStep('REPODIGEST',true);onStep('OS',false);
  assert.equal(image.Os,'linux');onStep('OS',true);onStep('ARCH',false);
  assert.equal(image.Architecture,'amd64');onStep('ARCH',true);
}
export function assertImage(info,image){
  assertImageMetadata(image);
  const refs=[IMMUTABLE_IMAGE_REF,'docker.io/library/'+IMMUTABLE_IMAGE_REF];
  assert.ok(info.Image===image.Id&&refs.includes(info.Config?.Image));
}
export async function removeOwned(docker,owner){
  let id=owner.id;
  if(!id){
    // Recover partial docker-run success by a label-filtered listing, not by name deletion.
    const rows=(await docker(['ps','-a','--no-trunc','--filter',`label=${OWNER_LABEL}=${owner.token}`,'--format','{{.ID}}'])).split('\n').filter(Boolean);
    if(!rows.length)return;
    assert.ok(rows.length===1&&containerId(rows[0]));id=rows[0];
  }
  assert.ok(containerId(id));
  const rows=JSON.parse(await docker(['inspect',id]));assert.ok(rows.length===1);
  assertOwned(rows[0],{...owner,id});
  await docker(['rm','-f',id]);
}
export async function cleanupResources({pools,removeContainer,removeFiles,ms=CLEANUP_MS,applicable={pools:true,container:true,files:true}}){
  const result={pools:applicable.pools?'OK':'NOT_REQUIRED',container:applicable.container?'OK':'NOT_REQUIRED',files:applicable.files?'OK':'NOT_REQUIRED'};
  for(const pool of pools)try{await bounded(()=>pool.end(),ms);}catch{result.pools='FAILED';}
  if(applicable.container)try{await bounded(removeContainer,ms);}catch{result.container='FAILED';}
  if(applicable.files)try{await bounded(removeFiles,ms);}catch{result.files='FAILED';}
  if(Object.values(result).some(status=>status==='FAILED')){
    throw failure('CLEANUP',undefined,'FAILED',null,{resourceCleanup:result});
  }
  return result;
}
