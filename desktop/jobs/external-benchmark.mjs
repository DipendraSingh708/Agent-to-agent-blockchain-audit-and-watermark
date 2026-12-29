import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { recover, minimum } from '../lib/planner.mjs';
import { loadExternal, digest, markedPlan, readOrder, verifyPlan } from '../lib/external.mjs';

const data = await loadExternal();
const trials = 1000;
const seed = 'BFCL-parallel-public-test-v1';
const output = new URL('external/', resultsRoot);
const tasks = data.evaluation;
const sizes = [24,tasks.length];
assert.ok(tasks.length>24 && new Set(tasks.map(t=>t.id)).size===tasks.length);
const patterns = ['random','prefix','suffix','block'];
const rows = sizes.flatMap(size=>patterns.flatMap(pattern=>
  [0,10,20,30,40,50,60,70,80,90,95,100].map(loss=>({
    size, pattern, loss, survivors:0, verifiedId:0, incorrectId:0, ambiguous:0, insufficient:0,
    inconsistent:0, unmarkedAccepted:0, wrongKeyAccepted:0,
  }))));
const draws = (trial,label)=>Buffer.from(digest([seed,trial,label].join('|')),'hex');
const unit = (trial,label)=>draws(trial,label).readUInt32BE(0)/2**32;
const controls = tasks.map(t=>readOrder({taskId:t.id, calls:t.calls}));
const examples = [];
let verifiedPlans = 0;
for (let trial=0;trial<trials;trial++) {
  // These reproducible public fixtures must never be used as deployment secrets.
  const key = draws(trial,'fixture-key'), other=draws(trial,'control-key');
  const id = draws(trial,'label')[0];
  const marks = tasks.map(t=>{
    const plan = markedPlan(t,key,id);
    verifyPlan(t,plan);
    verifiedPlans++;
    if(trial===0 && examples.length<3) examples.push({taskId:t.id,reference:t.calls,emitted:plan.calls});
    return readOrder(plan);
  });
  const random = tasks.map(t=>unit(trial,'mask:'+t.id));
  const offset = unit(trial,'block');
  for(const r of rows) {
    const missing = Math.round(r.size*r.loss/100);
    const start = r.pattern==='prefix' ? 0 : r.pattern==='suffix' ? r.size-missing : Math.floor(offset*(r.size-missing+1));
    const retained = [], unmarked = [];
    for(let i=0;i<r.size;i++){
      const erase = r.pattern==='random' ? random[i]<r.loss/100 : i>=start && i<start+missing;
      if(erase) continue;
      retained.push(marks[i]);
      unmarked.push(controls[i]);
    }
    const decoded = recover(retained,key);
    r.survivors+=retained.length;
    if(decoded.id===null) r[decoded.status]++;
    else if(decoded.id===id) r.verifiedId++;
    else r.incorrectId++;
    r.unmarkedAccepted+=Number(recover(unmarked,key).id!==null);
    r.wrongKeyAccepted+=Number(recover(retained,other).id!==null);
  }
  if ((trial+1)%100===0) console.log('Paired trials completed', trial+1,'/',trials);
}

function interval(count) {
  const z=1.96, p=count/trials, d=1+z*z/trials;
  const center=(p+z*z/(2*trials))/d;
  const radius=z*Math.sqrt(p*(1-p)/trials+z*z/(4*trials*trials))/d;
  return [center-radius,center+radius].map(n=>Number((100*n).toFixed(3)));
}
for(const r of rows) {
  assert.equal(r.verifiedId+r.incorrectId+r.ambiguous+r.insufficient+r.inconsistent,trials);
  assert.equal(r.incorrectId,0);
  if (r.loss===100) assert.equal(r.survivors+r.verifiedId+r.unmarkedAccepted+r.wrongKeyAccepted,0);
  if (r.loss===0 && r.size===tasks.length) assert.equal(r.verifiedId,trials);
  r.meanSurvivors=r.survivors/trials;
  r.ci95Percent=Object.fromEntries(['verifiedId','unmarkedAccepted','wrongKeyAccepted'].map(k=>[k,interval(r[k])]));
}
const report = {
  dataset:'BFCL V4', revision:data.revision, seed, tasks:data.tasks, eligible:tasks.length,
  development:data.development.map(t=>t.id), excluded:data.excluded, evaluation:tasks.map(t=>t.id),
  trials, minimum, verifiedPlans, examples, rows,
  method:'Offline reference plan permutations. No real API execution or model accuracy measurement.',
};
await mkdir(output,{recursive:true});
const temp = new URL('report-'+process.pid+'.tmp',output);
await writeFile(temp,JSON.stringify(report,null,2)+'\n');
await rename(temp,new URL('report.json',output));
console.log('Verified permutations',verifiedPlans,'over',tasks.length,'evaluation tasks');
console.table(rows.filter(r=>r.pattern==='random').map(({size,loss,verifiedId,unmarkedAccepted,wrongKeyAccepted})=>
  ({size,loss,verifiedId,unmarkedAccepted,wrongKeyAccepted})));
