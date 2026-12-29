import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createEvmEnvironment } from '../lib/evm-client.mjs';
import { keccakHash, idToBytes32, generatePartyKeyPair } from '../lib/jcs-keccak.mjs';
import { createReviewer, auditJournal } from '../lib/reviewer.mjs';
import { checkPlanningJournal, verifyPlanningCommitment } from '../lib/planning-proof.mjs';
import { planFor } from '../lib/workflow.mjs';
import { run, readJournal } from '../lib/exchange.mjs';
import { createObserver } from '../lib/observer.mjs';
import { loadOrders } from '../lib/orders.mjs';
import { checkRevocation, deadlineChecks, verifyPlan } from '../lib/verify.mjs';
import { makeTrace } from '../lib/planner.mjs';
import { openReport } from '../lib/archive.mjs';

process.env.UWS_USE_FALLBACK ??= '1';
const { orders } = loadOrders();

test('all 1,128 package counts map to valid linked tasks with distinct commitments', () => {
  const registry = new Map(['Buyer','Supplier','Carrier'].map(k=>[k,k+'-fixture']));
  const seen = new Set();
  assert.equal(orders.length,1128);
  for (const order of orders) {
    const [parent,child] = planFor('session',registry,'2027-01-01T00:00:00.000Z',order);
    assert.equal(child.terms.parentTaskId,parent.terms.taskId);
    assert.equal(child.task.quantity,parent.task.quantity);
    seen.add(parent.terms.taskHash);
  }
  assert.equal(seen.size,1128);
  assert.throws(()=>planFor('s',registry,'x',{...orders[0],quantity:-1}));
  assert.throws(()=>planFor('s',registry,'x',{...orders[0],quantity:1.2}));
});

test('planning method binds active grant, caller, task, session presence and unique ID', {timeout:120000}, async () => {
  const env = await createEvmEnvironment({rpcUrl:null});
  try {
    const keys = ['Buyer','Supplier','Carrier'].map(name=>[name,generatePartyKeyPair(name).publicKeyPem]);
    const header = {session:'contract-test',deadlineAt:new Date(Math.floor(Date.now()/1000)*1000+600000).toISOString(),keys,order:orders[1]};
    await createReviewer(env,header,()=>{});
    const {auditContract,grantContract} = env.contracts;
    const {owner,carrier} = env.signers;
    const {terms} = planFor(header.session,new Map(keys),header.deadlineAt,header.order)[0];
    const grant = idToBytes32(terms.grantId);
    const id = idToBytes32('test-planning');
    const args = [id,grant,keccakHash(header.session),terms.taskHash,keccakHash('plan')];
    const submit = auditContract.connect(owner).anchorPlanningRoot;
    const reverted = (promise,pattern) => assert.rejects(promise,e=>e.code==='CALL_EXCEPTION'&&pattern.test(e.message));
    await reverted(auditContract.connect(carrier).anchorPlanningRoot.staticCall(...args),/Only grant issuer/);
    await reverted(submit.staticCall(...args.with(3,keccakHash('other'))),/Wrong planning task/);
    await reverted(submit.staticCall(...args.with(2,'0x'+'0'.repeat(64))),/Missing session/);
    const genericId = idToBytes32('generic');
    await (await auditContract.connect(owner).anchorAuditRoot(...args.with(0,genericId))).wait();
    assert.equal(await auditContract.isPlanningRoot(genericId),false);
    await (await submit(...args)).wait();
    assert.equal(await auditContract.isPlanningRoot(id),true);
    await reverted(submit.staticCall(...args),/Anchor exists/);
    await (await grantContract.connect(owner).revokeGrant(grant)).wait();
    await reverted(submit.staticCall(...args.with(0,idToBytes32('fresh'))),/inactive or revoked/);
    assert.equal((await auditContract.getAnchor(id)).auditRoot,args[4]);
  } finally { await env.close(); }
});

test('live signed dataset journal rejects missing, reordered and modified evidence', {timeout:120000}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'a2a-integrated-'));
  t.after(()=>{
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    rmSync(dir,{recursive:true,force:true});
  });
  const key = Buffer.alloc(32,77);
  const report = await run('ganache',dir,{
    observe:true,anchorPlanning:true,order:orders[2], verifyPlan,
    module:new URL('../lib/supplier.mjs',import.meta.url),
    config:{mode:'marked',key:key.toString('hex'),id:0},
    async checkEvidence(entries,env,observer) {
      await checkRevocation(entries,env);
      await deadlineChecks(entries,observer);
      const fake = structuredClone(entries);
      const proof = fake.find(e=>e.type==='planning-anchor');
      const tx = fake.find(e=>e.hash===proof.transactionHash);
      const other = fake.find(e=>e.type==='transaction'&&e.action==='revoke');
      fake.splice(fake.indexOf(other),1);
      tx.hash=proof.transactionHash=other.hash;
      tx.block=proof.block=other.block;
      await assert.rejects(verifyPlanningCommitment(fake,env));
    },
  });
  assert.equal(report.transactions.length,17);
  assert.equal(report.planningProof.status,'VERIFIED');
  const entries = readJournal(join(dir,report.journal));
  const plan = checkPlanningJournal(entries);
  assert.deepEqual(plan.trace,makeTrace(key,0,report.session+'/purchase'));
  for(const type of ['planning','planning-anchor']) {
    assert.throws(()=>checkPlanningJournal(entries.filter(e=>e.type!==type)));
    assert.throws(()=>checkPlanningJournal([...entries,entries.find(e=>e.type===type)]));
  }
  for(const field of ['grantId','anchorId','sessionIdHash','taskHash','auditRoot','transactionHash','block']) {
    const copy=structuredClone(entries);
    copy.find(e=>e.type==='planning-anchor')[field]='other';
    assert.throws(()=>checkPlanningJournal(copy));
  }
  const swapped=structuredClone(entries);
  swapped.find(e=>e.type==='planning').trace.actions.reverse();
  assert.throws(()=>checkPlanningJournal(swapped),/signature/);
  const shifted=entries.filter(e=>e.type!=='planning-anchor');
  shifted.push(entries.find(e=>e.type==='planning-anchor'));
  assert.throws(()=>checkPlanningJournal(shifted),/sequence/);
  const observer = createObserver(dir,entries[0]);
  for (const i of [0,1]) {
    for (const type of ['accept','outcome','acknowledge']) {
      const copy=structuredClone(entries);
      const e=copy.find(x=>x.type===type && x.index===i);
      if(type==='accept') e.acceptance.payload.deadlineAt='2026-01-01T00:00:00.000Z';
      else e.result.shipping++;
      await assert.rejects(auditJournal(copy));
      assert.equal(observer.inspect(copy)[i].status,'INVALID');
    }
  }
});

test('the archive reader accepts only generated run names',async()=>{
  await assert.rejects(openReport('../data'),/Unknown run/);
});
