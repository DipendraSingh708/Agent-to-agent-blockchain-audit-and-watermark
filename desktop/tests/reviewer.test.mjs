import test from 'node:test';
import assert from 'node:assert/strict';
import { readJournal } from '../lib/exchange.mjs';
import { auditJournal } from '../lib/reviewer.mjs';
import { buildMerkleTree, hashEvidenceEvent, idToBytes32, keccakHash } from '../lib/jcs-keccak.mjs';

const source = readJournal(new URL('../fixtures/phase5-four-3f8338fe-85f2-4067-ab04-d3b5f0f9e024.jsonl',import.meta.url));
const replay = (entries, at=source[0].deadlineAt) => auditJournal(entries, null, at);

for (const index of [0,1]) {
  test('hop '+index+' distinguishes missing reports from a missing contract or event batch', async () => {
    const without = (...types) => source.filter(e => e.index !== index || !types.includes(e.type));
    for (const type of ['accept','events']) {
      const result = await replay(without(type));
      assert.equal(result.chainStatus,'CHAIN_INVALID_EVIDENCE');
      assert.equal(result.brokenAtHop,index);
    }
    for (const type of ['outcome','acknowledge']) {
      assert.equal((await replay(without(type))).chainStatus,'CHAIN_RECOVERED_SINGLE_PARTY');
    }
    const lost = without('outcome','acknowledge');
    const deadline = Date.parse(source[0].deadlineAt);
    assert.equal((await replay(lost,new Date(deadline-1).toISOString())).chainStatus,'CHAIN_PENDING');
    const due = await replay(lost);
    assert.equal(due.chainStatus,'CHAIN_UNRESOLVED_AT_DEADLINE');
    assert.equal(due.brokenAtHop,index);
  });

  test('hop '+index+' rejects missing reviewer time on each signed record', async () => {
    for (const type of ['accept','acknowledge','outcome']) {
      const entries = structuredClone(source);
      delete entries.find(e=>e.index===index && e.type===type).receivedAt;
      const result = await replay(entries);
      assert.equal(result.chainStatus,'CHAIN_INVALID_EVIDENCE');
      assert.equal(result.brokenAtHop,index);
    }
  });

  test('hop '+index+' rejects duplicate or incomplete event batches and mismatched artifacts', async () => {
    const entries = structuredClone(source);
    const batch = entries.find(e=>e.index===index && e.type==='events');
    assert.equal((await replay([...entries,batch])).chainStatus,'CHAIN_INVALID_EVIDENCE');
    const grantIdBytes32 = idToBytes32(entries.find(e=>e.index===index && e.type==='accept').acceptance.payload.grantId);
    const last = batch.entries.at(-1);
    last.itemHash = keccakHash({other:true});
    last.eventHash = hashEvidenceEvent({...last,grantIdBytes32});
    batch.root = buildMerkleTree(grantIdBytes32,batch.entries.map(e=>e.eventHash)).root;
    assert.equal((await replay(entries)).chainStatus,'CHAIN_INVALID_EVIDENCE');
    batch.entries.pop();
    assert.equal((await replay(entries)).chainStatus,'CHAIN_INVALID_EVIDENCE');
  });
}
