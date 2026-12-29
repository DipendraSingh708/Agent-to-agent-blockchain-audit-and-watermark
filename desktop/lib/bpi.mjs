import {dataRoot,resultsRoot} from '../paths.mjs';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateBpiNaiveMissingGr, evaluateBpiPolicyAware } from './baselines-v2.mjs';

const dataDir = fileURLToPath(new URL('purchasing/', dataRoot));

export function parseCsvLine(line) {
  const cols = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') inQ = !inQ;
    else if (ch === ',' && !inQ) {
      cols.push(cur);
      cur = '';
    } else cur += ch;
  }
  cols.push(cur);
  return cols;
}

export async function runBpi2019StreamingPolicyEvaluation(onCase) {
  const t0 = performance.now();
  const lines = name => createInterface({
    input: createReadStream(resolve(dataDir, name), { encoding: 'utf8' }), crlfDelay: Infinity,
  });
  const deleted = new Set();
  for await (const line of lines('bpi2019_audit_events.csv')) {
    if (!line.includes('Delete Purchase Order Item')) continue;
    const fields = parseCsvLine(line);
    if (fields[2] === 'Delete Purchase Order Item') deleted.add(fields[0]);
  }
  const stats = {
    totalItems: 0, naiveMissing: 0, waivedAndReversedOrDeleted: 0,
    policyAwareBreakdown: {}, falsePositives: null, falseNegatives: null,
    labelStatus: 'No independently adjudicated outcomes. Counts describe policy decisions only.',
  };
  for await (const line of lines('bpi2019_po_rules.csv')) {
    if (!line.trim() || line.startsWith('case_id,')) continue;
    const cols = parseCsvLine(line);
    if (cols.length !== 21 || !['true','false'].includes(cols[9])) throw new Error('Invalid BPI row');
    const goodsReceiptRequired = cols[9] === 'true';
    const grCount = Number(cols[13]);
    const cancelOrDeleteCount = Number(cols[19]);
    stats.totalItems++;
    if (evaluateBpiNaiveMissingGr({ grCount }) === 'FLAGGED_MISSING_GR') stats.naiveMissing++;
    if (!grCount && !goodsReceiptRequired && cancelOrDeleteCount) stats.waivedAndReversedOrDeleted++;
    const decision = evaluateBpiPolicyAware({
      goodsReceiptRequired, grCount, cancelOrDeleteCount, itemDeleted: deleted.has(cols[0]),
    });
    onCase?.({ id: cols[0], category: cols[7], goodsReceiptRequired, decision, grCount });
    stats.policyAwareBreakdown[decision] = (stats.policyAwareBreakdown[decision] ?? 0) + 1;
  }
  return { ...stats, timeMs: performance.now() - t0 };
}
