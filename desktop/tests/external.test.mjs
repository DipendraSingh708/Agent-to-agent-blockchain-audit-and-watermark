import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess, emitPlan, loadExternal, markedPlan, readOrder, verifyPlan } from '../lib/external.mjs';
import { choiceOf, recover } from '../lib/planner.mjs';

const {tasks,development,evaluation,excluded} = await loadExternal();
const key = Buffer.alloc(32,17);

test('pinned BFCL checksums and unique independent splits reconcile',()=>{
  assert.equal(tasks,440);
  assert.equal(evaluation.length,148);
  assert.equal(new Set([...development,...evaluation,...excluded].map(t=>t.id)).size,tasks);
  const dev = new Set(development.flatMap(t=>t.names));
  assert.ok(evaluation.every(t=>t.names.every(name=>!dev.has(name))));
  assert.ok(excluded.some(t=>t.reason==='duplicate plan'));
});

test('stateful, explicitly ordered and ambiguous call pairs are excluded',()=>{
  const task={id:'parallel_4',question:['call this then that'],function:[{name:'f'}]};
  const refs={id:task.id,ground_truth:[{f:{x:[1]}},{f:{x:[2]}}]};
  assert.match(assess(task,refs,'parallel').reason,/ordering/);
  task.question=['evaluate independently'];
  refs.ground_truth[0].f.x.push(2);
  assert.match(assess(task,refs,'parallel').reason,/ambiguous/);
  assert.ok(excluded.find(t=>t.id==='parallel_0'&&t.reason.includes('outside')));
  assert.throws(()=>assess(task,{...refs,id:'other'},'parallel'),/Unmatched/);
});

test('both observable orders preserve every function and argument, without editing source references',()=>{
  for(const task of evaluation) {
    const original=JSON.stringify(task.calls);
    for(const bit of [0,1]) {
      const replayed = JSON.parse(JSON.stringify(emitPlan(task,bit)));
      verifyPlan(task,replayed);
      assert.equal(choiceOf(readOrder(replayed)),bit);
      assert.deepEqual(replayed.calls.slice(2),task.calls.slice(2));
    }
    assert.equal(JSON.stringify(task.calls),original);
  }
});

test('changed arguments, transaction ID and altered remaining calls fail verification',()=>{
  const task=evaluation.find(t=>t.calls.length>2);
  const plan=structuredClone(emitPlan(task,1));
  assert.throws(()=>verifyPlan(task,{...plan,taskId:'unrelated'}));
  plan.calls[0]={different:{x:[999]}};
  assert.throws(()=>verifyPlan(task,plan),/arguments/);
  const lost=structuredClone(emitPlan(task,0));
  lost.calls.pop();
  assert.throws(()=>verifyPlan(task,lost));
  const changed=structuredClone(emitPlan(task,0));
  changed.calls[2]=changed.calls[0];
  assert.throws(()=>verifyPlan(task,changed),/another call/);
});

test('recover external plan orders across gaps and reject inadequate evidence',()=>{
  const records=evaluation.map(t=>readOrder(markedPlan(t,key,173)));
  assert.equal(recover(records.filter((_,i)=>i%2).reverse(),key).id,173);
  assert.equal(recover(records.slice(0,15),key).id,null);
  assert.equal(recover([],key).id,null);
  assert.equal(recover(records,Buffer.alloc(32,9)).id,null);
  assert.equal(recover(evaluation.map(t=>readOrder({taskId:t.id,calls:t.calls})),key).id,null);
  assert.throws(()=>recover([...records,records[0]],key),/Duplicate/);
});
