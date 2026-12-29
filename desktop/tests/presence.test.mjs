import test from 'node:test';
import assert from 'node:assert/strict';
import { planSupplier } from '../lib/presence-planner.mjs';
import { detect, recoverySweep } from '../lib/recovery.mjs';

const key = Buffer.alloc(32, 1);
const other = Buffer.alloc(32, 2);
const marked = [];
for (let i = 0; i < 12; i++) {
  await planSupplier({
    taskId: 'task-' + i, config: { mode: 'marked', key: key.toString('hex') },
    priceItems: () => 300, requestShipping: () => 50,
    record: trace => marked.push(trace),
  });
}

test('surviving decisions align by task ID and require enough evidence', () => {
  assert.deepEqual(detect(marked.toReversed(), key), detect(marked, key));
  assert.equal(detect(marked, other).detected, false);
  assert.equal(detect(marked.slice(0, 7), key).pValue, 1 / 128);
  assert.equal(detect(marked.slice(0, 6), key).insufficient, true);
  assert.equal(detect([], key).pValue, 1);
});

test('duplicate or damaged decisions cannot inflate the score', () => {
  assert.throws(() => detect([marked[0], marked[0]], key), /repeated/);
  assert.throws(() => detect([{ ...marked[0], actions: [] }], key), /both planning actions/);
});

test('all loss patterns score surviving actions only', () => {
  const unmarked = marked.map(row => ({ ...row, actions: row.actions.toReversed() }));
  const rows = recoverySweep({ marked, unmarked }, key, other);
  assert.equal(rows.length, 39);
  for (const { pattern, lost, omitted, detection } of rows) {
    assert.equal(new Set(omitted).size, lost);
    assert.equal(detection.marked.matches, 12 - lost);
    assert.equal(detection.marked.detected, lost <= 5);
    assert.equal(detection.unmarked.matches, 0);
    if (lost === 3) assert.deepEqual(omitted, {
      gaps: [2, 6, 10], prefix: [0, 1, 2], suffix: [9, 10, 11],
    }[pattern]);
  }
});
