import test from 'node:test';
import assert from 'node:assert/strict';
import { captureProcess } from './local-bootstrap-safety.mjs';
import { cleanEnvironment } from './local-bootstrap-operator.mjs';
import { createResultControl,readControlEvidence } from './local-bootstrap-control.mjs';
import { acceptanceResult,finishAcceptanceControl } from './local-bootstrap-entry-result.mjs';
import { assertOperatorCwd,operatorChildArguments,OPERATOR_ROOT } from './local-bootstrap-startup.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

test('operator refuses non-root cwd before startup',()=>{
  assert.doesNotThrow(()=>assertOperatorCwd(OPERATOR_ROOT));
  assert.throws(()=>assertOperatorCwd(tmpdir()),/startup refused/);
});

// The actual formal TS test/import graph is always used. Only its pre-fixture seam is enabled.
for(const defect of ['none','registration','selection','preload','tsx','result-env','invalid-destination','static-import','unsafe-seam','missing-seam','missing-boundary-marker'])test('formal startup / '+defect,async()=>{
  assertOperatorCwd();
  const control=await createResultControl();let capture,report;
  try{
    const env={...cleanEnvironment(process.env),NODE_ENV:'test',SEC_PROVISIONING_LOCAL:'1',
      LOCAL_OPERATOR_ABORT_FILE:control.abortFile,LOCAL_OPERATOR_STARTUP_ONLY:'1',LOCAL_OPERATOR_STARTUP_EVIDENCE_FILE:join(control.dir,'startup-evidence')};
    const args=operatorChildArguments();
    args.splice(3,0,'--import','./scripts/local-bootstrap-startup-block.mjs');
    if(defect==='registration')delete env.SEC_PROVISIONING_LOCAL;
    if(defect==='selection')args.splice(args.length-1,0,'--test-name-pattern=^NO_OPERATOR_TEST_SELECTED$');
    if(defect==='preload')args[2]='./scripts/does-not-exist-startup-preload.mjs';
    if(defect==='tsx')args[0]='node_modules/tsx/dist/does-not-exist-startup.mjs';
    if(defect==='result-env')delete env.LOCAL_OPERATOR_ABORT_FILE;
    if(defect==='invalid-destination')env.LOCAL_OPERATOR_ABORT_FILE=join(control.dir,'nested','abort');
    if(defect==='static-import')env.LOCAL_OPERATOR_STARTUP_IMPORT_FAILURE='1';
    if(defect==='unsafe-seam')env.LOCAL_OPERATOR_STARTUP_ONLY='invalid';
    if(defect==='missing-seam')delete env.LOCAL_OPERATOR_STARTUP_ONLY;
    if(defect==='missing-boundary-marker')env.LOCAL_OPERATOR_STARTUP_MARKER_MISSING='1';
    capture=await captureProcess(process.execPath,args,env,{timeoutMs:30000});
    assert.equal(capture.closeProven,true,'Startup child must close');
    const evidence=await readControlEvidence(control);
    report=acceptanceResult(capture,evidence.text,{readReason:evidence.reason});
    const milestones=(await readFile(join(control.dir,'startup-evidence'),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;})).trim().split('\n').filter(Boolean);
    const loaded=['PRELOAD_READY','MODULE_LOADED'],entered=[...loaded,'CALLBACK_ENTERED','ASYNC_IMPORT_LOADED'];
    const expected=defect==='none'?[...entered,'GATE_ACCEPTED','FIXTURE_BLOCKED','REPORT_REACHED','REPORT_WRITTEN']:
      defect==='invalid-destination'?[...entered,'GATE_ACCEPTED','FIXTURE_BLOCKED','REPORT_REACHED']:
      ['registration','selection'].includes(defect)?loaded:
      defect==='static-import'?['PRELOAD_READY','IMPORT_BLOCKED']:
      ['preload','tsx'].includes(defect)?[]:entered;
    assert.deepEqual(milestones,expected,'Fixed milestones must prove the injected boundary');
    if(defect==='none'){
      assert.equal(capture.status,0,'Formal startup must succeed');
      assert.equal(evidence.reason,'NONE');
      assert.equal(report.entryResultReason,'NONE');
      assert.equal(report.childProcessOutcome,'EXITED_ZERO');
      assert.equal(report.harnessStage,'FIXTURE');
      assert.equal(report.bootstrapExecution,'NOT_STARTED');
      assert.equal(report.executionCount,0);
      assert.equal(report.containerCreation,'NOT_ATTEMPTED');
      assert.equal(report.localOperatorStatus,'FAIL','Startup proof is not PG18 acceptance');
    }else{
      assert.equal(report.entryResultReason,'RESULT_MISSING');
      assert.equal(report.localOperatorStatus,'FAIL');
      const zero=['registration','selection'].includes(defect);
      assert.equal(capture.status,zero?0:1);
      assert.equal(report.childProcessOutcome,zero?'EXITED_ZERO':'EXITED_NONZERO');
    }
  }finally{
    const finished=await finishAcceptanceControl(report??{},control,{childRequested:true,capture});
    assert.equal(finished.controlDirectoryCleanup,'REMOVED');
  }
});
