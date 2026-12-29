import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const folder = new URL('ToolBench (2023)/', dataRoot);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', folder)));
const data = readFileSync(new URL('traces.json', folder), 'utf8').replaceAll('\r\n', '\n');
const traces = JSON.parse(data);

test('ToolBench snapshot matches the pinned projection and reference message positions', () => {
  const digest = createHash('sha256').update(data).digest('hex');
  assert.equal(digest, 'dc96b27c5e7dd055d6ad3f71b0a323c36e0c4b6bfa6035dae0cf4e0fb48ca718');
  assert.equal(digest, manifest.tracesSHA256);
  assert.equal(manifest.files.length, 15);
  assert.deepEqual(manifest.files.filter(file => file.excluded).map(file => file.id), ['G1/69','G3/8']);
  assert.deepEqual(traces.map(row => row.id), manifest.files.filter(file => !file.excluded).map(file => file.id));
  assert.equal(traces.flatMap(t => t.steps).length, 37);
  for (const row of traces) {
    const file = manifest.files.find(file => file.id === row.id);
    assert.deepEqual(row.steps.map(step => step.position), file.positions);
  }
});

// Compare surviving positions with the original transcript. Intervening
// non-call messages mean consecutive calls need not be two positions apart.
function missing(reference, observed) {
  const known = new Map(reference.map(step => [step.position, step]));
  let last = -1;
  for (const step of observed) {
    assert.ok(step.position > last, 'Repeated or reordered record');
    assert.deepEqual(step, known.get(step.position), 'Unexpected call or response');
    known.delete(step.position);
    last = step.position;
  }
  return [...known.keys()];
}

test('ToolBench detects omissions across every possible retained subset and rejects changed order or content', () => {
  for (const { steps } of traces) {
    for (let mask = 0; mask < 2 ** steps.length; mask++) {
      const survivors = steps.filter((_, i) => mask & (1 << i));
      const expected = steps.filter((_, i) => !(mask & (1 << i))).map(step => step.position);
      assert.deepEqual(missing(steps, survivors), expected);
    }
    assert.throws(() => missing(steps, steps.toReversed()), /reordered/);
    assert.throws(() => missing(steps, [...steps, steps.at(-1)]), /Repeated/);
    assert.throws(() => missing(steps, [{ ...steps[0], responseSHA256: 'changed' }]), /Unexpected/);
  }
});
