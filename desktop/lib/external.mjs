import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { choiceOf, makeTrace, version } from './planner.mjs';

export const datasetRoot = new URL('BFCL V4 (2025)/', dataRoot);
const revision = '6ea57973c7a6097fd7c5915698c54c17c5b1b6c8';
const counts = { parallel: 200, parallel_multiple: 200, live_parallel: 16, live_parallel_multiple: 24 };
export const digest = data => createHash('sha256').update(data).digest('hex');

// Exclusions from the review of function names for this revision. Omit the
// whole task if a call changes state, depends on a previous result, uses
// private state or falls outside the lookup/calculation replay scope.
const omitted = {
  live_parallel: [8,10,11,12,15],
  live_parallel_multiple: [0,2,3,8,9,10,11,12,17,21,23],
  parallel: [0,3,12,30,50,54,57,106,107,111,112,114,115,116,123,129,139,142,146,153,156,158,193],
  parallel_multiple: [9,10,16,18,21,24,26,27,41,44,49,52,54,55,64,65,72,82,88,89,94,114,117,118,127,
    131,133,138,141,142,143,145,146,149,150,151,155,158,159,162,170,176,179,189,193,194,195],
};
const ordered = /\b(then|before|after|afterwards|next|first|secondly|followed by|finally|subsequently|using (that|those|these|the result)|based on (that|those|the result)|in (that |the same )?order|in sequence|sequentially)\b/i;

// Object member ordering is irrelevant. Preserve arrays of acceptable
// argument values exactly as supplied by Berkeley, including optional values.
const canonical = value => {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if (value && typeof value === 'object') {
    return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  }
  return JSON.stringify(value);
};

export function assess(task, answer, group) {
  const { id, question, function: tools } = task;
  const match = /^([a-z_]+)_(\d+)(?:-\d+)*$/.exec(id);
  assert.ok(match && match[1] === group && id === answer.id, 'Unmatched task or category');
  const calls = answer.ground_truth;
  assert.ok(Array.isArray(calls) && Array.isArray(tools) && Array.isArray(question));
  if (omitted[group].includes(Number(match[2]))) return {id, reason:'outside reviewed independent calls'};
  if (ordered.test(JSON.stringify(question))) return {id, reason:'possible ordering constraint'};
  if (calls.length < 2) return {id, reason:'fewer than two calls'};
  const names = calls.map(call => {
    assert.equal(Object.keys(call).length,1);
    return Object.keys(call)[0];
  });
  if (names.some(name=>!tools.some(tool=>tool.name===name))) return {id, reason:'unknown function'};
  const tokens = calls.map(canonical);
  if (new Set(tokens).size !== calls.length) return {id, reason:'repeated call'};
  // Check for overlapping alternatives on the selected pair. Require a
  // different function or at least one argument with disjoint alternatives.
  if (names[0] === names[1]) {
    const [a,b] = calls.map((call,i)=>call[names[i]]);
    const distinct = Object.keys(a).some(k=>Array.isArray(a[k]) && Array.isArray(b[k]) &&
      a[k].length && b[k].length && a[k].every(x=>!b[k].some(y=>canonical(x)===canonical(y))));
    if (!distinct) return {id, reason:'ambiguous pair'};
  }
  return {id, group, names, calls, tokens};
}

export async function loadExternal(root=datasetRoot) {
  const manifest = JSON.parse(await readFile(new URL('manifest.json',root)));
  assert.equal(manifest.revision,revision,'Review exclusions before changing BFCL version');
  async function parse(file,count) {
    const raw = await readFile(new URL(file,root));
    assert.equal(digest(raw),manifest.files.find(f=>f.file===file)?.sha256,'Checksum mismatch in '+file);
    const rows = raw.toString().trim().split(/\r?\n/).map(s=>JSON.parse(s));
    assert.equal(rows.length,count);
    assert.equal(new Set(rows.map(r=>r.id)).size,count,'Duplicate ID');
    return rows;
  }
  const accepted = [], excluded = [], seen = new Set(), plans = new Set();
  for (const [group,count] of Object.entries(counts)) {
    const name = 'BFCL_v4_'+group+'.json';
    const tasks = await parse('raw/'+name,count);
    const answers = new Map((await parse('ground_truth/'+name,count)).map(r=>[r.id,r]));
    for (const task of tasks) {
      assert.ok(answers.has(task.id) && !seen.has(task.id),'Missing or repeated task '+task.id);
      seen.add(task.id);
      const item = assess(task,answers.get(task.id),group);
      if (item.reason) { excluded.push(item); continue; }
      const fingerprint = digest(JSON.stringify([...item.tokens].sort()));
      if (plans.has(fingerprint)) { excluded.push({id:item.id,reason:'duplicate plan'}); continue; }
      plans.add(fingerprint);
      accepted.push(item);
    }
  }
  // Reserve entire function families for development. If any participant
  // in a multi-call task belongs to the dev set, keep the task out of eval.
  const devFunctions = new Set(accepted.flatMap(t=>t.names).filter(n=>parseInt(digest('dev:'+n).slice(0,8),16)%20===0));
  const split = t=>t.names.some(n=>devFunctions.has(n));
  const development = accepted.filter(split);
  const blocked = new Set(development.flatMap(t=>t.names));
  const evaluation = accepted.filter(t=>!t.names.some(n=>blocked.has(n)));
  const evaluationIds = new Set(evaluation.map(t=>t.id));
  for (const t of accepted) if(!evaluationIds.has(t.id) && !split(t)) excluded.push({id:t.id,reason:'shared development function'});
  return {revision, tasks:seen.size, development, evaluation, excluded};
}

export function emitPlan(task, bit) {
  assert.ok(bit===0 || bit===1);
  const calls = task.calls.slice();
  if (Number(task.tokens[0]>task.tokens[1]) !== bit) [calls[0],calls[1]]=[calls[1],calls[0]];
  return {taskId:task.id, calls};
}

// Re-read the observed order without the embedding key, expected ID or answers.
// Canonical ascending order represents 0 and descending order represents 1.
export function readOrder({taskId,calls}) {
  const a = canonical(calls[0]), b = canonical(calls[1]);
  assert.ok(taskId && calls.length>=2 && a!==b,'No distinguishable pair');
  return {taskId,version,actions:a<b ? ['price-items','request-shipping'] : ['request-shipping','price-items']};
}

export function verifyPlan(task, plan) {
  assert.equal(task.id,plan.taskId);
  const tokens = plan.calls.map(canonical);
  assert.equal(tokens.length,task.tokens.length);
  assert.ok((tokens[0]===task.tokens[0] && tokens[1]===task.tokens[1]) ||
            (tokens[1]===task.tokens[0] && tokens[0]===task.tokens[1]),'Call or arguments changed');
  for(let i=2;i<tokens.length;i++) assert.equal(tokens[i],task.tokens[i],'Changed another call');
}

export function markedPlan(task,key,id) {
  return emitPlan(task,choiceOf(makeTrace(key,id,task.id)));
}
