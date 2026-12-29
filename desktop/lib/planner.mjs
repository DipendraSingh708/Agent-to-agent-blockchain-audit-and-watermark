import assert from 'node:assert/strict';
import { createHmac, randomInt } from 'node:crypto';

export const version = 'supplier-rlnc-v1';
const schedules = [['price-items','request-shipping'], ['request-shipping','price-items']];
export const minimum = 16; // 8 payload bits plus 8 consistency checks

function packet(key, taskId) {
  assert.ok(Buffer.isBuffer(key) && key.length === 32);
  assert.ok(typeof taskId === 'string' && taskId.length);
  const bytes = createHmac('sha256', key).update(JSON.stringify([version, taskId])).digest();
  return { coefficients: bytes[0], pad: bytes[1] & 1 };
}

function parity(n) {
  n ^= n >> 4;
  n ^= n >> 2;
  return (n ^ (n >> 1)) & 1;
}

export function makeTrace(key, id, taskId) {
  assert.ok(Number.isInteger(id) && id >= 0 && id <= 255);
  const { coefficients, pad } = packet(key, taskId);
  const choice = parity(coefficients & id) ^ pad;
  return { version, taskId, actions: [...schedules[choice]] };
}

export function choiceOf(trace) {
  assert.equal(trace.version, version);
  const choice = schedules.findIndex(s => Array.isArray(trace.actions) && trace.actions.length === 2 &&
    s.every((a,i) => a === trace.actions[i]));
  assert.ok(choice >= 0, 'Invalid planning order');
  return choice;
}

export async function planSupplier({ taskId, config, priceItems, requestShipping, record }) {
  assert.ok(['marked','unmarked'].includes(config?.mode));
  const trace = config.mode === 'marked'
    ? makeTrace(Buffer.from(config.key, 'hex'), config.id, taskId)
    : { version, taskId, actions: [...schedules[randomInt(2)]] };
  const ops = { 'price-items': priceItems, 'request-shipping': requestShipping };
  const result = {};
  for (const name of trace.actions) result[name] = await ops[name]();
  await record(trace);
  return { subtotal: result['price-items'], delivery: result['request-shipping'] };
}

// Input is a single deployment's verified records. For one byte the entire
// RLNC codebook fits in memory. Keep only IDs compatible with every packet.
export function recover(traces, key) {
  const seen = new Set();
  let candidates = Array.from({ length: 256 }, (_, i) => i);
  for (const trace of traces) {
    const { taskId } = trace;
    assert.ok(!seen.has(taskId), 'Duplicate task');
    seen.add(taskId);
    const choice = choiceOf(trace);
    const { coefficients, pad } = packet(key, taskId);
    candidates = candidates.filter(id => parity(id & coefficients) === (choice ^ pad));
  }
  const status = !candidates.length ? 'inconsistent' : candidates.length > 1 ? 'ambiguous' :
    seen.size < minimum ? 'insufficient' : 'recovered';
  return { status, records: seen.size, candidates: candidates.length,
    id: status === 'recovered' ? candidates[0] : null };
}
