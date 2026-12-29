import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { mkdtempDisposableSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { loadDeliveryAuditEvents } from '../lib/dataset.mjs';
import { createObserver } from '../lib/observer.mjs';
import { roles, planFor } from '../lib/workflow.mjs';
import { generatePartyKeyPair, keccakHash, signJcsPayload } from '../lib/jcs-keccak.mjs';
import { createSignedOutcomeV2 } from '../lib/completeness-checker.mjs';
import { loadOrders } from '../lib/orders.mjs';

// A controlled clock replays the time between dispatch and delivery. Both the
// receiver's store and the signatures are new test fixtures, not OCEL fields.
const source = new URL('delivery_audit_events (2026).csv', dataRoot);
const {packagesMap} = loadDeliveryAuditEvents(source);
const {orders} = loadOrders();
assert.equal(orders.length,packagesMap.size);
const keys = new Map(roles.map(role=>[role,generatePartyKeyPair(role)]));
const registry = new Map(roles.map(role=>[role,keys.get(role).publicKeyPem]));
const rows = [];
const dir = mkdtempDisposableSync(join(tmpdir(),'a2a-service-replay-'));
try {
  for(const order of orders) {
    const delivery = packagesMap.get(order.part);
    const start = Date.parse(delivery.sendEvent.eventTime);
    const end = Date.parse(delivery.deliveredEvent.eventTime);
    const deadline = start + 48*3600000;
    assert.ok(end>=start);
    const header = {session:'delivery-'+order.part, keys:[...registry], deadlineAt:new Date(deadline).toISOString(),order};
    const {terms} = planFor(header.session,registry,header.deadlineAt,order)[1];
    const {taskId,parentTaskId,caseOrChainId,providerId,requesterId} = terms;
    const payload = {...terms,acceptedAt:new Date(start).toISOString(),challenge:randomUUID()};
    const acceptance = {payload,acceptanceHash:keccakHash(payload),signatures:Object.fromEntries(
      [requesterId,providerId].map(role=>[role,signJcsPayload(payload,keys.get(role).privateKeyPem)]))};
    const result = {package:order.part, eventId:delivery.deliveredEvent.eventId, units:order.quantity};
    const signed = role=>createSignedOutcomeV2({taskId,parentTaskId,caseOrChainId,
      acceptanceHash:acceptance.acceptanceHash,outcomeType:'completed',occurredAt:new Date(end).toISOString(),
      resultDetails:result,recordedBy:role,signerPrivateKeyPem:keys.get(role).privateKeyPem});
    const outcome = signed(providerId);
    const entries = [{type:'accept',index:1,acceptance},{type:'outcome',index:1,receipt:outcome,result},
      {type:'acknowledge',index:1,receipt:signed(requesterId),result}];
    const service = createObserver(dir.path,header,{clock:()=>end});
    const noWrite = service.inspect(entries)[1].status;
    assert.equal(noWrite,'UNRESOLVED');
    service.store(requesterId,{index:1,evidence:{acceptance,outcome,result}});
    const reviewer = createObserver(dir.path,header);
    const normal = reviewer.inspect(entries)[1].status;
    const lostReports = reviewer.inspect(entries.slice(0,1))[1].status;
    assert.equal(normal,end<=deadline?'ON_TIME':'LATE');
    assert.equal(normal,lostReports);
    rows.push({package:order.part,elapsedSeconds:(end-start)/1000,normal,lostReports,noWrite});
    if(rows.length%50===0 || rows.length===orders.length) console.log('Deliveries checked',rows.length,'of',orders.length);
  }
} finally {dir.remove();}
const summary = {packages:rows.length,onTime:rows.filter(r=>r.normal==='ON_TIME').length,
  late:rows.filter(r=>r.normal==='LATE').length,unresolvedWithoutWrite:rows.filter(r=>r.noWrite==='UNRESOLVED').length,
  matchedWithReportsHidden:rows.filter(r=>r.normal===r.lostReports).length};
const out = new URL('validation/', resultsRoot);
mkdirSync(out,{recursive:true});
writeFileSync(new URL('service-replay.json',out), JSON.stringify({
  method:'Delivery timestamps as a controlled store clock. Experimental 48-hour deadline from dispatch. Synthetic signed evidence, no chain.',
  sha256:createHash('sha256').update(readFileSync(source)).digest('hex'),summary,rows},null,2)+'\n');
console.table(summary);
