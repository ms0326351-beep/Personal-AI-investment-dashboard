import { validateHarnessResult,validateHarnessShape,validateHarnessConsistency,missingChildResult,passInvariant } from './local-bootstrap-observability.mjs';
import { cleanupResultControl } from './local-bootstrap-control.mjs';
export const CHILD_PROCESS_OUTCOMES=new Set(['NOT_STARTED','SPAWN_FAILED','EXITED_ZERO','EXITED_NONZERO','SIGNALED','CAPTURE_FAILED','UNKNOWN']);
export function childProcessOutcome(child,{requested=true}={}){
  if(!requested)return 'NOT_STARTED';
  if(child?.spawnFailedProven===true)return 'SPAWN_FAILED';
  if(child?.exitEvidence?.observed===true){
    if(typeof child.exitEvidence.signal==='string'&&child.exitEvidence.signal.length>0)return 'SIGNALED';
    if(Number.isInteger(child.exitEvidence.status))return child.exitEvidence.status===0?'EXITED_ZERO':'EXITED_NONZERO';
  }
  if(child?.closeProven===true){
    if(typeof child.signal==='string'&&child.signal.length>0)return 'SIGNALED';
    if(Number.isInteger(child.status))return child.status===0?'EXITED_ZERO':'EXITED_NONZERO';
  }
  if(child?.error||['TIMEOUT','SIGNAL','STREAM_FAILED','OUTPUT_LIMIT'].includes(child?.captureReason)||child?.reaping==='NOT_PROVEN')return 'CAPTURE_FAILED';
  return 'UNKNOWN';
}
export const ENTRY_REASONS=new Set(['NONE','RESULT_MISSING','RESULT_READ_FAILED','RESULT_ZERO_BYTE','RESULT_OVERSIZED','RESULT_MALFORMED',
  'RESULT_SCHEMA_INVALID','RESULT_SEMANTIC_INVALID','CAPTURE_SPAWN_FAILED','CAPTURE_TIMEOUT','CAPTURE_SIGNAL','CAPTURE_STREAM_FAILED',
  'CAPTURE_OUTPUT_LIMIT','CAPTURE_REAPING_NOT_PROVEN','CHILD_TERMINATED_BEFORE_RESULT','CHILD_EXIT_NONZERO','CONTROL_CLEANUP_FAILED','UNCLASSIFIED']);
function captureReason(child){
  if(child.reaping==='NOT_PROVEN')return 'CAPTURE_REAPING_NOT_PROVEN';
  const reasons={SPAWN_FAILED:'CAPTURE_SPAWN_FAILED',TIMEOUT:'CAPTURE_TIMEOUT',SIGNAL:'CAPTURE_SIGNAL',STREAM_FAILED:'CAPTURE_STREAM_FAILED',OUTPUT_LIMIT:'CAPTURE_OUTPUT_LIMIT'};
  return Object.hasOwn(reasons,child.captureReason)?reasons[child.captureReason]:child.error?'UNCLASSIFIED':'NONE';
}
// Only a strict, bounded result file is consumed. TAP/stdout/stderr are never parsed.
export function acceptanceResult(child,text,{readReason='NONE'}={}){
  let value,reason=ENTRY_REASONS.has(readReason)?readReason:'UNCLASSIFIED';
  if(reason==='NONE'){
    if(text===undefined)reason='RESULT_MISSING';
    else if(typeof text!=='string')reason='RESULT_SCHEMA_INVALID';
    else if(Buffer.byteLength(text)===0)reason='RESULT_ZERO_BYTE';
    else if(Buffer.byteLength(text)>4096)reason='RESULT_OVERSIZED';
    else try{const candidate=JSON.parse(text);
      if(!validateHarnessShape(candidate))reason='RESULT_SCHEMA_INVALID';
      else if(!validateHarnessConsistency(candidate))reason='RESULT_SEMANTIC_INVALID';else value=candidate;
    }catch{reason='RESULT_MALFORMED';}
  }
  const capture=captureReason(child);
  if(capture!=='NONE')reason=capture;
  else if(!value&&child.signal)reason='CHILD_TERMINATED_BEFORE_RESULT';
  else if(value&&child.status!==0)reason='CHILD_EXIT_NONZERO';
  value=value??missingChildResult();
  const pass=child.status===0&&!child.error&&reason==='NONE'&&validateHarnessResult(value)&&passInvariant(value);
  // A valid child failure/transaction is never replaced by a parent diagnosis.
  return {localOperatorStatus:pass?'PASS':'FAIL',exitCode:pass?0:1,...value,entryResultReason:reason,childProcessOutcome:childProcessOutcome(child)};
}
export async function finishAcceptanceControl(report,control,options){
  const controlDirectoryCleanup=await cleanupResultControl(control,options);
  if(['REMOVED','NOT_REQUIRED'].includes(controlDirectoryCleanup))return {...report,controlDirectoryCleanup};
  const reason=controlDirectoryCleanup==='PRESERVED_UNREAPED'?'CAPTURE_REAPING_NOT_PROVEN':'CONTROL_CLEANUP_FAILED';
  return {...report,localOperatorStatus:'FAIL',exitCode:1,harnessStatus:'FAIL',harnessStage:report.harnessStage??'CLEANUP',
    validatedErrorCode:report.validatedErrorCode??'UNCLASSIFIED',cleanupStatus:report.cleanupStatus==='FAILED'?'FAILED':'PARTIAL',
    entryResultReason:report.entryResultReason&&report.entryResultReason!=='NONE'?report.entryResultReason:reason,controlDirectoryCleanup};
}
