import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const seed = process.env.A2A_SEED || '101';
if (!/^\d{1,9}$/.test(seed)) throw new Error('A2A_SEED must be 1 to 9 digits');

function rank(salt, id) {
  return createHash('sha256').update(JSON.stringify([salt, id])).digest('hex');
}

// Stable split across runs; change only the assignment of injected scenarios.
export function splitFor(id) {
  return parseInt(rank('holdout', id).slice(0, 8), 16) % 5 === 0 ? 'holdout' : 'development';
}

export function assignment(id, scenarios) {
  return scenarios[parseInt(rank(seed, id).slice(0, 8), 16) % scenarios.length];
}

export function score(cases, variants) {
  const scores = {};
  for (const variant of variants) {
    const counts = { tp: 0, fn: 0, fp: 0, tn: 0 };
    for (const row of cases) {
      const flagged = row.predictions[variant].detectedProblem;
      if (typeof flagged !== 'boolean' || typeof row.problem !== 'boolean') throw new Error('Missing label');
      counts[row.problem ? (flagged ? 'tp' : 'fn') : (flagged ? 'fp' : 'tn')]++;
    }
    scores[variant] = counts;
  }
  return scores;
}

export function recordCases(dir, name, cases) {
  const file = name + '-cases-' + seed + '.jsonl';
  writeFileSync(join(dir, file), cases.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8');
  const variants = Object.keys(cases[0].predictions);
  const subsets = {
    all: cases,
    holdout: cases.filter(row => row.split === 'holdout'),
    development: cases.filter(row => row.split === 'development'),
    sourceDelay: cases.filter(row => row.scenario === 'SOURCE_DELAY'),
    simulated: cases.filter(row => row.scenario !== 'SOURCE_DELAY'),
  };
  return { seed, file, confusion: Object.fromEntries(
    Object.entries(subsets).map(([key, rows]) => [key, score(rows, variants)])
  ) };
}

export function prediction({ classification, detectedProblem, brokenAtHop }) {
  return { classification, detectedProblem, brokenAtHop };
}
