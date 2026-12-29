import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { randomBytes, randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { run, readJournal } from '../lib/exchange.mjs';
import { checkPlanningJournal } from '../lib/planning-proof.mjs';
import { loadOrders } from '../lib/orders.mjs';
import { checkRevocation, deadlineChecks, verifyPlan } from '../lib/verify.mjs';
import { recover, minimum, makeTrace } from '../lib/planner.mjs';

const network = process.argv[2] || 'ganache';
const count = Number(process.argv[3] ?? 24);
assert.ok(['ganache','single','four'].includes(network));
const {source, sha256, orders} = loadOrders();
assert.ok(Number.isInteger(count) && count > 0 && count <= orders.length);
const startedAt = new Date().toISOString();
const runId = startedAt.replace(/[:.]/g,'-')+'-'+network;
const output = fileURLToPath(new URL('live/'+runId+'/', resultsRoot));
await mkdir(output,{recursive:true});
const key = randomBytes(32), other = randomBytes(32), id = randomInt(256);
const sessions = [], traces = [];
process.env.UWS_USE_FALLBACK ??= '1';
console.log(runId, source, orders.length,'packages');
for (let i=0;i<count;i++) {
  const order = orders[Math.floor(orders.length*i/count)];
  console.log('Audit step',i+1,count,'setup');
  const path = join(output,'session-'+(i+1));
  let deadlines;
  const report = await run(network,path,{
    module:new URL('../lib/supplier.mjs',import.meta.url),
    config:{ mode:'marked',key:key.toString('hex'),id }, verifyPlan,
    order, anchorPlanning:true, observe:true,
    progress(stage){console.log('Audit step',i+1,count,stage);},
    async checkEvidence(entries,env,observer) {
      await checkRevocation(entries,env);
      deadlines = await deadlineChecks(entries,observer);
    },
  });
  const entries = readJournal(join(path,report.journal));
  const { trace } = checkPlanningJournal(entries);
  assert.equal(report.planningProof.status,'VERIFIED');
  assert.deepEqual(trace,makeTrace(key,id,trace.taskId));
  assert.equal(report.quote.total,175*order.quantity);
  assert.equal(report.quote.shipping,25*order.quantity);
  assert.equal(report.audit.chainStatus,'CHAIN_COMPLETE');
  assert.equal(report.transactions.length,17);
  assert.equal(report.postRevocationDecision,'BLOCK');
  assert.equal(report.observations.length,2);
  for (const row of report.observations) assert.equal(row.status,'ON_TIME');
  for (const type of ['accept','outcome','acknowledge','events']) {
    assert.equal(entries.filter(e=>e.type===type).length,2);
  }
  traces.push(trace);
  sessions.push({ session:report.session,order,quote:report.quote.total,actions:trace.actions,
    transactions:report.transactions.length, commitment:report.planningProof, consensus:report.consensus,
    chainStatus:report.audit.chainStatus, afterRevocation:report.postRevocationDecision,
    observations:report.observations,deadlines, journal:'session-'+(i+1)+'/'+report.journal });
  console.log('Verified',i+1,'of',count,order.part,'on both hops');
}
const sweep = traces.concat([null]).map((_,lost)=>{
  const keep = traces.slice(lost);
  return { lost, ...recover(keep,key), wrongKey:recover(keep,other).status };
});
const full = sweep[0];
const report = {runId,startedAt,finishedAt:new Date().toISOString(),network,source,sha256,
  available:orders.length,count,expectedId:id,minimum,sweep,sessions,
  recovered:full.id===id,acceptedWrongKey:sweep.filter(r=>r.wrongKey==='recovered').length};
const pending = join(output,'pending.json');
await writeFile(pending,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
if (count>=minimum) assert.equal(full.id,id);
await rename(pending,join(output,'report.json'));
console.log(full.id===null ? 'Insufficient evidence for an ID' : 'Recovered ID '+full.id,
  'from',count,'sessions. Results:',output);
