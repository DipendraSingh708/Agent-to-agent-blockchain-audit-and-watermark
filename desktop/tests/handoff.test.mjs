import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generatePartyKeyPair, keccakHash } from '../lib/jcs-keccak.mjs';
import { createPeer, listen } from '../lib/peer.mjs';
import { auditJournal } from '../lib/reviewer.mjs';
import { readJournal, run } from '../lib/exchange.mjs';
import { waitForTimestamp } from '../lib/workflow.mjs';

test('reviewer rejects malformed and far-future timestamps', async () => {
  await assert.rejects(waitForTimestamp('invalid'));
  await assert.rejects(waitForTimestamp(new Date(Date.now() + 60000).toISOString()));
  await waitForTimestamp(new Date(Date.now() + 2).toISOString());
});

function fixture() {
  let now = 10000;
  const keys = ['Buyer', 'Supplier', 'Carrier'].map(generatePartyKeyPair);
  const registry = new Map(keys.map(k => [k.partyId, k.publicKeyPem]));
  const peer = (i, session = 'first') => createPeer({
    name: keys[i].partyId, privateKeyPem: keys[i].privateKeyPem, registry, session, clock: () => now,
  });
  return { buyer: peer(0), supplier: peer(1), carrier: peer(2), other: peer(1,'other'),
    expire() { now += 120001; } };
}

test('signed messages reject a changed task, wrong peer, different session, expiry and replay', () => {
  const { buyer, supplier, carrier, other, expire } = fixture();
  const request = buyer.seal('Supplier', 'perform', { quantity: 1 });
  const altered = structuredClone(request);
  altered.payload.body.quantity = 100;
  assert.throws(() => supplier.open(altered, 'Buyer', 'perform'));
  assert.throws(() => supplier.open(request, 'Carrier', 'perform'));
  assert.throws(() => carrier.open(request, 'Buyer', 'perform'));
  assert.throws(() => other.open(request, 'Buyer', 'perform'));
  assert.equal(supplier.open(request, 'Buyer', 'perform').quantity, 1);
  assert.throws(() => supplier.open(request, 'Buyer', 'perform'), /Repeated/);
  const stale = buyer.seal('Supplier', 'hello', {});
  expire();
  assert.throws(() => supplier.open(stale, 'Buyer', 'hello'));
});

test('buyer requires a supplier signature bound to this exact challenge request', () => {
  const { buyer, supplier, carrier } = fixture();
  const req = buyer.seal('Supplier', 'hello', {});
  const stale = buyer.seal('Supplier', 'hello', {});
  const reply = supplier.seal('Buyer','hello.reply',{}, keccakHash(req.payload));
  assert.throws(() => buyer.open(reply, 'Supplier','hello.reply',stale));
  const wrong = carrier.seal('Buyer','hello.reply',{}, keccakHash(req.payload));
  wrong.payload.from = 'Supplier';
  assert.throws(() => buyer.open(wrong, 'Supplier','hello.reply',req));
  assert.deepEqual(buyer.open(reply, 'Supplier','hello.reply',req), {});
});

test('HTTP requires a live challenge and permits a single task', async t => {
  const { buyer, supplier, carrier } = fixture();
  let count = 0;
  const server = await listen(supplier, 'Buyer', async () => ({ count: ++count }));
  t.after(() => server.close());
  const { port } = server.address();
  await assert.rejects(carrier.call('Supplier', port, 'hello', {}));
  await assert.rejects(buyer.call('Supplier', port, 'perform', {}));
  const { challenge } = await buyer.call('Supplier', port, 'hello', {});
  await assert.rejects(buyer.call('Supplier', port, 'perform', { challenge: 'wrong' }));
  assert.equal((await buyer.call('Supplier', port, 'perform', { challenge })).count, 1);
  await assert.rejects(buyer.call('Supplier', port, 'perform', { challenge }));
  assert.equal(count, 1);
});

test('three processes close two signed hops and replay distinguishes receipt loss from tampering', { timeout: 120000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'a2a-phase5-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const report = await run('ganache', dir);
  assert.equal(new Set(Object.values(report.processes)).size, 3);
  assert.equal(report.quote.total, 350);
  assert.equal(report.transactions.length, 16);
  assert.equal(report.postRevocationDecision, 'BLOCK');
  const path = join(dir, report.journal);
  assert.doesNotMatch(readFileSync(path,'utf8'), /PRIVATE KEY/);
  const entries = readJournal(path);
  assert.equal((await auditJournal(entries)).chainStatus, 'CHAIN_COMPLETE');
  const missing = entries.filter(e => e.type !== 'acknowledge' || e.index !== 1);
  assert.equal((await auditJournal(missing)).chainStatus, 'CHAIN_RECOVERED_SINGLE_PARTY');
  const lost = missing.filter(e => e.type !== 'outcome' || e.index !== 1);
  const late = await auditJournal(lost, null, report.deadlineAt);
  assert.equal(late.chainStatus, 'CHAIN_UNRESOLVED_AT_DEADLINE');
  assert.equal(late.brokenAtHop, 1);
  const altered = structuredClone(entries);
  altered.find(e => e.type === 'accept').handshake.reply.payload.body.challenge = 'changed';
  await assert.rejects(auditJournal(altered));
  const relabelled = structuredClone(entries);
  relabelled.find(e => e.type === 'outcome').type = 'acknowledge';
  await assert.rejects(auditJournal(relabelled));
  entries.find(e => e.type === 'events').entries[0].decision = 'BLOCK';
  await assert.rejects(auditJournal(entries));
});
