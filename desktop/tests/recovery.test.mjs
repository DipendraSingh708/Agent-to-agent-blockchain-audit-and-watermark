import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTrace, planSupplier, recover } from '../lib/planner.mjs';
const key = Buffer.alloc(32, 7);
const records = id => Array.from({ length: 64 }, (_, i) => makeTrace(key, id, 'session-'+i+'/purchase'));

test('all byte IDs survive gaps and reordering', () => {
  for (let id=0; id<256; id++) {
    const rows = records(id).filter((_, i) => i%2).reverse();
    assert.equal(recover(rows, key).id, id);
  }
});
test('insufficient or invalid evidence cannot identify a Supplier', () => {
  const rows = records(0);
  for (let i=0; i<16; i++) assert.equal(recover(rows.slice(0,i), key).id, null);
  assert.equal(recover(rows,Buffer.alloc(32,8)).id, null);
  assert.throws(() => recover([...rows,rows[0]],key), /Duplicate/);
  assert.throws(() => recover([{ ...rows[0], actions: [] }],key), /Invalid/);
  rows[0].actions.reverse();
  assert.equal(recover(rows,key).status,'inconsistent');
});
test('actual planner performs signed-order operations with unchanged quote inputs', async () => {
  const traces = [];
  for (let i=0;i<32;i++) {
    const actions = [];
    const result = await planSupplier({taskId:'order-'+i, config:{mode:'marked',id:173,key:key.toString('hex')},
      priceItems(){actions.push('price-items');return 300},
      requestShipping(){actions.push('request-shipping');return 50},
      record(trace){assert.deepEqual(trace.actions,actions); traces.push(trace)}});
    assert.deepEqual(result,{subtotal:300,delivery:50});
  }
  assert.equal(recover(traces,key).id,173);
});
