import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const source = 'om_multihop_chains (2026).csv';

export function loadOrders() {
  const bytes = readFileSync(new URL('' + source, dataRoot));
  const [header, ...lines] = bytes.toString('utf8').trim().split(/\r?\n/);
  assert.ok(header.startsWith('package_id,order_ids,order_count,'));
  const ids = new Set();
  const orders = lines.map(line => {
    const [part, list, count] = line.split(',');
    assert.ok(/^p-\d+$/.test(part) && !ids.has(part), 'Invalid or duplicate package');
    ids.add(part);
    const orderIds = list.split('|');
    assert.ok(orderIds.every(id => /^o-\d+$/.test(id)));
    assert.equal(new Set(orderIds).size, Number(count));
    // A quote unit is one constituent order. Prices and region are test fixtures.
    return { part, quantity:Number(count), region:'local' };
  });
  return { source, sha256:createHash('sha256').update(bytes).digest('hex'), orders };
}
