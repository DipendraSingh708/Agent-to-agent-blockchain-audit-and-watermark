import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(process.env.A2A_HOME,'datasets','purchasing');

async function countCsvRows(filePath) {
  let lines = 0;
  let header = '';
  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (lines === 0) header = line;
    if (line.trim()) lines += 1;
  }
  return { header, rowCount: lines - 1 };
}

test('P2P cleaned CSVs match expected counts and populated attributes', async () => {
  const chains = await countCsvRows(resolve(dataDir, 'p2p_chains.csv'));
  assert.equal(chains.rowCount, 1598);
  assert.ok(chains.header.startsWith('chain_id,pr_id,quotation_id,po_id,buyer_org,purchasing_group,vendor_code'));

  const events = await countCsvRows(resolve(dataDir, 'p2p_audit_events.csv'));
  assert.equal(events.rowCount, 19319);
  assert.ok(events.header.includes('parent_object_id,hop_level'));

  const sampleLines = readFileSync(resolve(dataDir, 'p2p_chains.csv'), 'utf8').trim().split('\n').slice(1, 6);
  for (const line of sampleLines) {
    const cols = line.split(',');
    assert.ok(cols[5].length > 0, 'purchasing_group should be populated');
    assert.ok(cols[6].startsWith('VENDOR-'), 'vendor_code should be anonymized');
  }
});

test('Order Management multi-hop CSV matches 1,128 packages', async () => {
  const om = await countCsvRows(resolve(dataDir, 'om_multihop_chains.csv'));
  assert.equal(om.rowCount, 1128);
  assert.ok(om.header.startsWith('package_id,order_ids,order_count,customer_codes'));
});

test('BPI Challenge 2019 cleaned CSVs match 251,734 PO items and policy breakdown', async () => {
  const summary = JSON.parse(readFileSync(resolve(dataDir, 'bpi2019_summary.json'), 'utf8'));
  assert.equal(summary.totalTraces, 251734);
  assert.equal(summary.totalRawEvents, 1595923);
  assert.equal(summary.totalCleanedEvents, 1441708);
  assert.equal(summary.itemCategoryBreakdown['2-way match | GR_req=false | GR_IV=false'], 1044);

  const rules = await countCsvRows(resolve(dataDir, 'bpi2019_po_rules.csv'));
  assert.equal(rules.rowCount, 251734);

  const events = await countCsvRows(resolve(dataDir, 'bpi2019_audit_events.csv'));
  assert.equal(events.rowCount, 1441708);

  const benchmark = await countCsvRows(resolve(dataDir, 'bpi2019_benchmark.csv'));
  assert.equal(benchmark.rowCount, 5044);
});
