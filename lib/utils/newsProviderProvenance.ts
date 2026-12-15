import type { MarketImpactAnalysis } from '../types/newsAnalysis';

export interface NewsProviderProvenanceRecord {
  format: 'news-provider-provenance-j2-v1';
  assurance: 'provider-local-execution-chain';
  algorithm: 'SHA-256';
  requestEncoding: 'utf8-exact-body';
  resultEncoding: 'utf8-json-provider-constrained-v1';
  resultStage: 'provider-constrained';
  requestBodySha256: string;
  resultSha256: string;
  /** Hash of UTF-8 JSON.stringify([format, resultStage, requestBodySha256, resultSha256]). */
  correspondenceSha256: string;
}
export type NewsProviderProvenance =
  | { status: 'captured'; record: NewsProviderProvenanceRecord }
  | { status: 'unavailable'; reason: 'capture_failed' };
export interface NewsAnalysisWithProvenance {
  analysis: MarketImpactAnalysis;
  provenance: NewsProviderProvenance;
}

/** Provider-internal capture helper, NOT an attestation API for arbitrary caller data.
 * The caller must pass the exact body already handed to fetcher and its successfully
 * validated/constrained result from the same invocation. No HTTP options, headers,
 * response objects, errors, model receipt claims, clock, IO or persistent state.
 * Returned records contain only fixed metadata and digests, never either preimage.
 */
export async function captureNewsProviderProvenance(
  requestBody:string, analysis:MarketImpactAnalysis,
):Promise<NewsProviderProvenance> {
  try {
    if(typeof requestBody!=='string' || requestBody.length===0) throw new Error('Invalid capture input');
    // Reject accessors/exotic values before JSON serialization; no input mutation.
    const active=new Set<object>();
    const inspect=(value:unknown):void=>{
      if(value===null || typeof value==='string' || typeof value==='boolean' ||
        (typeof value==='number' && Number.isFinite(value))) return;
      if(!value || typeof value!=='object' || active.has(value)) throw new Error('Invalid capture result');
      if(Array.isArray(value)) {
        if(Object.getPrototypeOf(value)!==Array.prototype || Reflect.ownKeys(value).length!==value.length+1) throw new Error('Invalid capture array');
        for(let i=0;i<value.length;i++) if(!Object.hasOwn(value,i)) throw new Error('Sparse capture array');
      } else if(![Object.prototype,null].includes(Object.getPrototypeOf(value))) throw new Error('Invalid capture object');
      active.add(value);
      for(const key of Reflect.ownKeys(value)) {
        if(Array.isArray(value) && key==='length') continue;
        const d=Object.getOwnPropertyDescriptor(value,key);
        if(typeof key!=='string' || !d || !d.enumerable || !('value' in d)) throw new Error('Invalid capture property');
        inspect(d.value);
      }
      active.delete(value);
    };
    inspect(analysis);
    const resultJson=JSON.stringify(analysis);
    if(typeof resultJson!=='string') throw new Error('Missing capture result');
    // Snapshot both serialized preimages before the first await. Hashing starts only
    // after Provider success; it must never delay the original fetch invocation.
    const encoder=new TextEncoder();
    const requestBytes=encoder.encode(requestBody),resultBytes=encoder.encode(resultJson);
    const hash=async(bytes:Uint8Array):Promise<string>=>Array.from(
      new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',new Uint8Array(bytes).buffer)),
      b=>b.toString(16).padStart(2,'0'),
    ).join('');
    const requestBodySha256=await hash(requestBytes);
    const resultSha256=await hash(resultBytes);
    const correspondenceSha256=await hash(encoder.encode(JSON.stringify([
      'news-provider-provenance-j2-v1','provider-constrained',requestBodySha256,resultSha256,
    ])));
    return {status:'captured',record:{format:'news-provider-provenance-j2-v1',assurance:'provider-local-execution-chain',
      algorithm:'SHA-256',requestEncoding:'utf8-exact-body',resultEncoding:'utf8-json-provider-constrained-v1',
      resultStage:'provider-constrained',requestBodySha256,resultSha256,correspondenceSha256}};
  } catch {
    return {status:'unavailable',reason:'capture_failed'};
  }
}
