import assert from 'node:assert/strict';
import { expectedChoice, recordedChoice } from './presence-planner.mjs';

export const threshold = 0.01;

// Each surviving signed plan is one observation. Task IDs preserve alignment
// across gaps, regardless of where the surviving record appears in the array.
export function detect(rows, candidateKey) {
  const seen = new Set();
  let matches = 0;
  for (const row of rows) {
    assert.ok(row.taskId && !seen.has(row.taskId), 'Missing or repeated task ID');
    seen.add(row.taskId);
    if (recordedChoice(row) === expectedChoice(candidateKey, row.taskId)) matches++;
  }
  const trials = seen.size;
  assert.ok(trials <= 32, 'Expected at most 32 signed decisions per group');
  let combinations = 1;
  let tail = 0;
  for (let k = 0; k <= trials; k++) {
    if (k >= matches) tail += combinations;
    combinations *= (trials - k) / (k + 1);
  }
  const pValue = tail / (2 ** trials);
  const insufficient = 2 ** -trials > threshold;
  return { matches, trials, pValue, detected: pValue <= threshold, insufficient };
}

export function compare(marked, unmarked, key, comparisonKey) {
  return {
    marked: detect(marked, key),
    unmarked: detect(unmarked, key),
    wrongKey: detect(marked, comparisonKey),
  };
}

// Drop indices by position only, using the same mask for both groups.
export function recoverySweep(samples, key, comparisonKey) {
  const size = samples.marked.length;
  assert.equal(samples.unmarked.length, size);
  const results = [];
  for (const pattern of ['gaps', 'prefix', 'suffix']) {
    for (let lost = 0; lost <= size; lost++) {
      const omitted = [];
      for (let i = 0; i < lost; i++) {
        if (pattern === 'prefix') omitted.push(i);
        else if (pattern === 'suffix') omitted.push(size - lost + i);
        else omitted.push(Math.floor((i + 0.5) * size / lost));
      }
      const keep = (_, index) => !omitted.includes(index);
      const marked = samples.marked.filter(keep);
      const unmarked = samples.unmarked.filter(keep);
      results.push({ pattern, lost, omitted, detection: compare(marked, unmarked, key, comparisonKey) });
    }
  }
  return results;
}
