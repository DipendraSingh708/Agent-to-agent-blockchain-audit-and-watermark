import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
const origin='http://127.0.0.1:'+Number(process.env.A2A_PRODUCT_PORT ?? 8781);
async function request(path,post=false) {
  const response = await fetch(origin+path,post?{method:'POST',headers:{origin,'x-a2a-local':'1'}}:{});
  assert.equal(response.status,200,path);
  return response.json();
}
const scenarios = {};
for (const [name,expected] of Object.entries({complete:'CHAIN_COMPLETE',single:'CHAIN_RECOVERED_SINGLE_PARTY',missing:'CHAIN_UNRESOLVED_AT_DEADLINE'})) {
  const audit = await request('/api/scenario/'+name,true);
  assert.equal(audit.verdict,expected);
  if(name==='missing') assert.equal(audit.brokenAtHop,1);
  scenarios[name] = audit.verdict;
}
const {live,external,delivery,bpi} = await request('/api/features');
assert.equal(delivery.packages,delivery.onTime+delivery.late);
assert.equal(bpi.totalItems,Object.values(bpi.policyAwareBreakdown).reduce((a,b)=>a+b,0));
assert.equal(external.tasks,440);
assert.equal(external.rows.length,96);
assert.ok(live.ganache);
const runs = [];
for(const r of Object.values(live)) {
  assert.equal(r.count,r.sessions.length);
  assert.equal(r.sweep.length,r.count+1);
  for(const s of r.sessions) {
    assert.equal(s.commitment.status,'VERIFIED');
    assert.equal(s.afterRevocation,'BLOCK');
    assert.deepEqual(s.observations.map(o=>o.status),['ON_TIME','ON_TIME']);
    assert.deepEqual(s.deadlines.map(d=>d.identified),[0,1]);
  }
  if (r.count>=r.minimum) assert.equal(r.sweep[0].id,r.expectedId);
  assert.equal(r.sweep.at(-1).id,null);
  runs.push(r.runId);
}
const {methods} = await request('/api/benchmark');
assert.ok(methods.length>0);
const checkedAt=new Date().toISOString();
const result={checkedAt,scenarios,runs,packages:delivery.packages,purchases:bpi.totalItems,externalConditions:external.rows.length};
console.log(result);
const dir=new URL('validation/', resultsRoot);
await mkdir(dir,{recursive:true});
await writeFile(new URL('dashboard-check.json',dir),JSON.stringify(result,null,2)+'\n');
