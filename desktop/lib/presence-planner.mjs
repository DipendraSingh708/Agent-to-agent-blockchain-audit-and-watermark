import assert from 'node:assert/strict';
import { createHmac, randomInt } from 'node:crypto';

export const planVersion = 'supplier-action-order-v1';
const schedules = [
  ['price-items', 'request-shipping'],
  ['request-shipping', 'price-items'],
];

export function expectedChoice(key, taskId) {
  assert.ok(Buffer.isBuffer(key) && key.length === 32, 'A 32-byte experiment key is required');
  return createHmac('sha256', key)
    .update(JSON.stringify([planVersion, taskId]))
    .digest()[0] & 1;
}

export function recordedChoice(trace) {
  assert.equal(trace.version, planVersion);
  const index = schedules.findIndex(schedule => schedule.length === trace.actions?.length &&
    schedule.every((action, position) => action === trace.actions[position]));
  assert.ok(index >= 0, 'The Supplier must execute both planning actions');
  return index;
}

export async function planSupplier({ taskId, config, priceItems, requestShipping, record }) {
  assert.ok(['marked', 'unmarked'].includes(config?.mode), 'Missing Prototype 4 planning mode');
  const choice = config.mode === 'marked'
    ? expectedChoice(Buffer.from(config.key, 'hex'), taskId)
    : randomInt(schedules.length);
  const operations = { 'price-items': priceItems, 'request-shipping': requestShipping };
  const results = {};
  const actions = [];
  for (const action of schedules[choice]) {
    results[action] = await operations[action]();
    actions.push(action);
  }
  await record({ version: planVersion, taskId, actions });
  return { subtotal: results['price-items'], delivery: results['request-shipping'] };
}
