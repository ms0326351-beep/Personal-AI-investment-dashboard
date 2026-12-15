// Local disposable PG18 only. Do not load env files or forward database credentials.
import { cleanEnvironment } from './local-bootstrap-operator.mjs';
import { captureProcess,gracefulStop } from './local-bootstrap-safety.mjs';
import { acceptanceResult,finishAcceptanceControl } from './local-bootstrap-entry-result.mjs';
import { createObservation } from './local-bootstrap-observability.mjs';
import { createResultControl,readControlEvidence } from './local-bootstrap-control.mjs';
import { writeFile } from 'node:fs/promises';
import { assertOperatorCwd,operatorChildArguments } from './local-bootstrap-startup.mjs';
const controller=new AbortController(),stop=()=>controller.abort();
process.on('SIGINT',stop);process.on('SIGTERM',stop);
let control,report,capture,childMayHaveStarted=false;
try{
assertOperatorCwd();
control=await createResultControl();const abortFile=control.abortFile;
const env={...cleanEnvironment(process.env),NODE_ENV:'test',SEC_PROVISIONING_LOCAL:'1',LOCAL_OPERATOR_ABORT_FILE:abortFile};
childMayHaveStarted=true;
capture=await captureProcess(process.execPath,operatorChildArguments(),env,
  {signal:controller.signal,timeoutMs:600000,terminationMs:105000,terminate:(lifecycle,options)=>{
    // Cross-platform cooperative cancellation lets the test own its resource cleanup.
    return gracefulStop(lifecycle,{...options,requestStop:()=>writeFile(abortFile,'STOP'),graceMs:90000});
  }});
const evidence=await readControlEvidence(control);
report=acceptanceResult(capture,evidence.text,{readReason:evidence.reason});process.exitCode=report.exitCode;
}catch{
  if(childMayHaveStarted)report=acceptanceResult({status:null,error:true},undefined);
  else {const observation=createObservation();observation.fail('CONFIGURATION');report={localOperatorStatus:'FAIL',exitCode:1,...observation.result(),entryResultReason:'UNCLASSIFIED',childProcessOutcome:'NOT_STARTED'};}
  process.exitCode=1;
}
finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
  report=await finishAcceptanceControl(report,control,{childRequested:childMayHaveStarted,capture});process.exitCode=report.exitCode;
}
console.log(JSON.stringify(report));
