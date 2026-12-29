import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Each array position identifies the same anonymous example across seeds.
// A value points at a recorded combination of expected and observed outcomes.
export function replay(name, seed) {
  assert.ok(['delivery','p2p','om'].includes(name));
  const source = new URL('../baselines/'+name+'-cases.json',import.meta.url);
  const { patterns, seeds } = JSON.parse(readFileSync(source,'utf8'));
  return seeds[seed].map((index,id)=>{
    assert.ok(Number.isInteger(index) && patterns[index]);
    return {id:String(id), ...patterns[index]};
  });
}
