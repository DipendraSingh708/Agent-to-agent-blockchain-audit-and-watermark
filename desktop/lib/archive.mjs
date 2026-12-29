import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJournal } from './exchange.mjs';
import { auditJournal } from './reviewer.mjs';
import { createObserver } from './observer.mjs';
import { checkPlanningJournal } from './planning-proof.mjs';
import { loadOrders } from './orders.mjs';
import { deadlineChecks, verifyPlan } from './verify.mjs';

const root = fileURLToPath(new URL('live/', resultsRoot));
const validId = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-(ganache|single|four)$/;
export async function openReport(id) {
  assert.ok(validId.test(id), 'Unknown run');
  const run = JSON.parse(await readFile(join(root,id,'report.json'),'utf8'));
  assert.equal(run.runId,id);
  assert.equal(run.network,id.split('-').at(-1));
  assert.equal(run.count,run.sessions.length);
  return run;
}
export async function latestLive() {
  const results = {};
  const names = await readdir(root).catch(err => {
    if (err.code !== 'ENOENT') throw err;
    return [];
  });
  for (const name of names.filter(n=>validId.test(n)).sort().reverse()) {
    const network = name.split('-').at(-1);
    if (results[network]) continue;
    try {
      results[network] = await openReport(name);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return results;
}

export function readSession(run,index) {
  assert.ok(validId.test(run.runId) && Number.isInteger(index) && index>=0 && index<run.count);
  const session = run.sessions[index];
  assert.match(session.session,/^[a-f0-9-]{36}$/);
  assert.ok(['ganache','single','four'].includes(run.network));
  const dir = join(root,run.runId,'session-'+(index+1));
  const entries = readJournal(join(dir,'phase5-'+run.network+'-'+session.session+'.jsonl'));
  const [header] = entries;
  assert.equal(header.session,session.session);
  assert.equal(header.mode,run.network);
  assert.deepEqual(header.order,session.order);
  assert.ok(header.observerPublicKey,'Missing observer identity');
  const observer = createObserver(dir,header);
  return {entries,observer,session};
}

export async function verifySession(run,index) {
  const {entries,observer,session} = readSession(run,index);
  const audit = await auditJournal(entries,null,entries[0].deadlineAt);
  assert.equal(audit.chainStatus,'CHAIN_COMPLETE');
  const {anchor,trace} = checkPlanningJournal(entries);
  verifyPlan(entries.find(e=>e.type==='planning'),entries[0]);
  for (const field in anchor) assert.equal(anchor[field],session.commitment[field]);
  assert.equal(session.commitment.status,'VERIFIED');
  assert.equal(session.commitment.contract,entries[0].addresses.audit);
  assert.deepEqual(trace.actions,session.actions);
  assert.deepEqual(observer.inspect(entries),session.observations);
  assert.ok(session.observations.every(o=>o.status==='ON_TIME'));
  assert.deepEqual(await deadlineChecks(entries,observer),session.deadlines);
  const txs = entries.filter(e=>e.type==='transaction');
  assert.equal(txs.length,17);
  assert.equal(txs.at(-1).action,'revoke');
  assert.equal(new Set(txs.map(t=>t.hash)).size,txs.length);
  assert.equal(session.afterRevocation,'BLOCK');
  const quote = entries.find(e=>e.type==='outcome' && e.index===0).result;
  assert.equal(quote.total,175*session.order.quantity);
  assert.equal(quote.total,session.quote);
  return {index, task:session.order.part, transactions:txs.length, hops:audit.hopResults.length};
}

export async function verifyArchive(run) {
  const {orders,sha256} = loadOrders();
  assert.equal(run.sha256,sha256);
  assert.equal(run.available,orders.length);
  assert.equal(new Set(run.sessions.map(s=>s.session)).size,run.count);
  const cases = [];
  for (let i=0;i<run.count;i++) {
    assert.deepEqual(run.sessions[i].order,orders[Math.floor(orders.length*i/run.count)]);
    cases.push(await verifySession(run,i));
  }
  assert.equal(run.sweep.length,run.count+1);
  for (const [i,r] of run.sweep.entries()) {
    assert.equal(r.lost,i);
    assert.equal(r.records,run.count-i);
    if (r.records < run.minimum) assert.equal(r.id,null);
    if (r.id!==null) assert.equal(r.id,run.expectedId);
  }
  if (run.count>=run.minimum) assert.equal(run.sweep[0].id,run.expectedId);
  return { runId:run.runId,network:run.network,packages:cases.length,
    signedHops:cases.reduce((sum,c)=>sum+c.hops,0),transactions:cases.reduce((sum,c)=>sum+c.transactions,0),
    recoveredId:run.sweep[0].id, mostDropped:run.sweep.findLast(r=>r.id!==null)?.lost ?? null };
}
