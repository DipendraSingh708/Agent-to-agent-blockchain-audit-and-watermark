import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { generatePartyKeyPair, keccakHash, signJcsPayload } from '../lib/jcs-keccak.mjs';
import { createSignedOutcomeV2 } from '../lib/completeness-checker.mjs';
import { createObserver } from '../lib/observer.mjs';
import { roles, planFor } from '../lib/workflow.mjs';

const deadline = Date.parse('2025-01-01T10:00:00.000Z');
const iso = ms => new Date(ms).toISOString();

function fixture(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'a2a-observer-'));
  t.after(() => dir.remove());
  const keys = new Map(roles.map(role => [role, generatePartyKeyPair(role)]));
  const registry = new Map(roles.map(role => [role, keys.get(role).publicKeyPem]));
  const header = { session: randomUUID(), deadlineAt: iso(deadline), keys: [...registry],
    order: { part: 'BOX', region: 'north', quantity: 4 } };
  const plan = planFor(header.session, registry, header.deadlineAt, header.order);
  let now;
  const observer = createObserver(dir.path, header, { clock: () => now++ });
  function prepare(index, challenge = randomUUID(), amount = 100) {
    const { terms } = plan[index];
    const { requesterId, providerId, taskId, parentTaskId, caseOrChainId } = terms;
    const payload = { ...terms, acceptedAt: iso(deadline - 1000), challenge };
    const acceptance = { payload, acceptanceHash: keccakHash(payload), signatures:
      Object.fromEntries([requesterId, providerId].map(id =>
        [id, signJcsPayload(payload, keys.get(id).privateKeyPem)])) };
    const result = index ? { shipping: amount, region: 'north' } : { total: 600 + amount, shipping: amount };
    const signed = id => createSignedOutcomeV2({ taskId, parentTaskId, caseOrChainId,
      acceptanceHash: acceptance.acceptanceHash, outcomeType: 'completed', occurredAt: iso(deadline-500),
      resultDetails: result, recordedBy: id, signerPrivateKeyPem: keys.get(id).privateKeyPem });
    const outcome = signed(providerId);
    const message = { kind: 'store', index, evidence: { acceptance, outcome, result } };
    const entries = [{ type: 'accept', index, acceptance }, { type: 'outcome', index, receipt: outcome, result },
      { type: 'acknowledge', index, receipt: signed(requesterId), result }];
    const base = join(dir.path, 'receiver-store', requesterId + '-' + acceptance.acceptanceHash);
    return { entries, message, challenge, base, write(ms, sender = requesterId) {
      now = ms;
      observer.store(sender, message);
    } };
  }
  const reopen = () => createObserver(dir.path, structuredClone(header));
  return { prepare, reopen };
}

test('storage at deadline counts even when first read is later, early signature cannot hide late storage', t => {
  const { prepare, reopen } = fixture(t);
  const parent = prepare(0), child = prepare(1);
  // Supplied times are ignored by the service.
  child.message.evidence.storedAt = iso(deadline - 99);
  child.write(deadline + 1);
  parent.write(deadline);
  const audit = reopen();
  const [buyer, supplier] = audit.inspect([...parent.entries, ...child.entries]);
  assert.equal(buyer.status, 'ON_TIME');
  assert.equal(buyer.storedAt, iso(deadline));
  assert.equal(buyer.observedAt, iso(deadline + 1));
  assert.equal(supplier.status, 'LATE');
  assert.equal(supplier.storedAt, iso(deadline + 1));
  assert.throws(() => audit.store('Buyer', parent.message), /read-only/);
});

test('missing reports leave stored results visible, signed reports alone cannot prove a write', t => {
  const { prepare, reopen } = fixture(t);
  const parent = prepare(0), child = prepare(1);
  parent.write(deadline - 10);
  const audit = reopen();
  assert.equal(audit.inspect(parent.entries.slice(0, 2))[0].status, 'ON_TIME');
  assert.equal(audit.inspect(parent.entries.slice(0, 1))[0].status, 'ON_TIME');
  const rows = audit.inspect([...parent.entries, ...child.entries]);
  assert.deepEqual(rows.map(r => r.status), ['ON_TIME', 'UNRESOLVED']);
  assert.equal(rows[1].storedAt, null);
});

test('only the receiver can store a valid quote and repeated submissions preserve the first write', t => {
  const { prepare, reopen } = fixture(t);
  const child = prepare(1);
  assert.throws(() => child.write(deadline, 'Carrier'), /receiver/);
  child.write(deadline - 5);
  child.write(deadline + 5);
  const audit = reopen();
  assert.equal(audit.inspect(child.entries)[1].storedAt, iso(deadline - 5));
  const retry = prepare(1);
  assert.equal(audit.inspect(retry.entries)[1].status, 'UNRESOLVED');
  retry.write(deadline + 5);
  assert.equal(audit.inspect(retry.entries)[1].status, 'LATE');
  const conflict = prepare(1, child.challenge, 900);
  assert.throws(() => conflict.write(deadline + 10), /Conflicting retry/);
  assert.equal(audit.inspect(conflict.entries)[1].status, 'INVALID');
  assert.equal(audit.inspect([...retry.entries, ...child.entries])[1].status, 'INVALID');
});

test('replay rejects changed quote, proof time, acceptance and acknowledgment', t => {
  const { prepare, reopen } = fixture(t);
  const buyer = prepare(0), child = prepare(1);
  buyer.write(deadline + 2);
  child.write(deadline - 30);
  const audit = reopen();
  for (const tamper of [
    rows => { rows[0].acceptance.payload.caseOrChainId = 'other'; },
    rows => { rows[2].receipt.signature = 'invalid'; },
  ]) {
    const rows = structuredClone(child.entries);
    tamper(rows);
    assert.equal(audit.inspect(rows)[1].status, 'INVALID');
  }
  const proof = buyer.base + '.proof.json';
  const forged = JSON.parse(readFileSync(proof, 'utf8'));
  forged.payload.storedAt = iso(deadline - 10);
  writeFileSync(proof, JSON.stringify(forged));
  const quote = child.base + '.json';
  const replacement = JSON.parse(readFileSync(quote, 'utf8'));
  replacement.result.shipping = 1;
  writeFileSync(quote, JSON.stringify(replacement));
  assert.deepEqual(audit.inspect([...buyer.entries, ...child.entries]).map(r => r.status), ['INVALID','INVALID']);
});
