import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEvmEnvironment } from './evm-client.mjs';
import { auditJournal, createReviewer } from './reviewer.mjs';
import { roles } from './workflow.mjs';
import { createObserver } from './observer.mjs';
import { verifyPlanningCommitment } from './planning-proof.mjs';
import { local } from '../besu/init.mjs';

const results = fileURLToPath(new URL('', resultsRoot));
export function readJournal(path) {
  return readFileSync(path, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
}

async function confirmBlock(mode, height, expectedHash) {
  const ports = mode === 'four' ? [8545,8546,8547,8548] : [8545];
  await Promise.all(ports.map(async port => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const response = await fetch('http://127.0.0.1:' + port, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber',
          params: ['0x' + height.toString(16), false] }),
        signal: AbortSignal.timeout(5000),
      });
      const { result, error } = await response.json();
      if (error) throw Error(error.message);
      if (result) {
        assert.equal(result.hash, expectedHash);
        return;
      }
      await delay(500);
    }
    throw Error('Block unavailable on port ' + port);
  }));
  return { height, hash: expectedHash, ports };
}

function startAgent(name, review, fail, module = new URL('./agent.mjs', import.meta.url)) {
  const child = fork(module, [name],
    { windowsHide: true, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const waiters = new Map();
  const wait = type => new Promise(resolve => waiters.set(type, resolve));
  const key = wait('key');
  child.on('error', fail);
  child.on('exit', code => fail(Error(name + ' exited ' + code)));
  child.on('message', async message => {
    try {
      if (message.type === 'review') {
        await review(name, message);
        child.send({ type: 'reviewed', id: message.id, ok: true });
      } else if (message.type === 'failed') {
        throw Error(name + ': ' + message.error);
      } else {
        const resolve = waiters.get(message.type);
        if (!resolve) throw Error('Unexpected message from ' + name);
        waiters.delete(message.type);
        resolve(message);
      }
    } catch (err) { fail(err); }
  });
  return {
    name, child, key,
    command(message, response) {
      const result = wait(response);
      child.send(message);
      return result;
    },
  };
}

export async function run(mode = 'ganache', output = results, supplier = null) {
  assert.ok(['ganache','single','four'].includes(mode));
  const rpcUrl = mode === 'ganache' ? null : 'http://127.0.0.1:8545';
  const session = randomUUID();
  const env = await createEvmEnvironment({ rpcUrl, keyDir: join(local, mode) });
  const agents = [];
  let timer;
  try {
    mkdirSync(output, { recursive: true });
    const journal = 'phase5-' + mode + '-' + session + '.jsonl';
    const path = join(output, journal);
    const save = entry => appendFileSync(path, JSON.stringify(entry) + '\n', { flush: true });
    const stopped = Promise.withResolvers();
    timer = setTimeout(() => stopped.reject(Error('Agent exchange timed out')), 180000);
    const guard = p => Promise.race([p, stopped.promise]);
    let reviewer, observer;
    for (const name of roles) {
      agents.push(startAgent(name, async (sender, message) => {
        if (observer && message.kind === 'store') return observer.store(sender, message);
        if (supplier && sender === 'Supplier' && message.kind === 'planning') {
          assert.equal(message.index, 0);
          const { trace, signature } = message.evidence;
          const entry = { type: 'planning', index: 0, sender, trace, signature };
          supplier.verifyPlan(entry, header);
          save(entry);
          if (supplier.anchorPlanning) save(await reviewer.anchorPlanning(entry));
          return;
        }
        return reviewer.review(sender, message);
      }, stopped.reject, name === 'Supplier' ? supplier?.module : undefined));
    }
    const keys = await guard(Promise.all(agents.map(async a => [a.name, (await a.key).publicKeyPem])));
    assert.equal(new Set(keys.map(([,key]) => key)).size, 3);
    const deadlineAt = new Date((Math.floor(Date.now()/1000) + 600) * 1000).toISOString();
    const header = { type: 'inventory', session, mode, deadlineAt, keys, addresses: env.addresses,
      processes: Object.fromEntries(agents.map(a => [a.name, a.child.pid])) };
    if (supplier?.order) header.order = supplier.order;
    if (supplier?.observe) observer = createObserver(output, header);
    writeFileSync(path, JSON.stringify(header) + '\n', { flag: 'wx', flush: true });
    reviewer = await guard(createReviewer(env, header, save));
    const ports = Object.fromEntries(await guard(Promise.all(agents.map(async a => {
      const { port } = await a.command({
        type: 'configure', session, deadlineAt, keys, order: header.order, observe: !!observer,
        planning: a.name === 'Supplier' ? supplier?.config : undefined,
      }, 'ready');
      return [a.name, port];
    }))));
    await guard(Promise.all(agents.map(a => a.command({ type: 'connect', ports }, 'connected'))));
    supplier?.progress?.('request');
    const quote = await guard(agents[0].command({ type: 'start' }, 'done'));
    supplier?.progress?.('review');
    const transactions = await guard(reviewer.closeGrants());
    const entries = readJournal(path);
    const audit = await auditJournal(entries, env.contracts.auditContract);
    const observations = observer?.inspect(entries);
    const planningProof = supplier?.anchorPlanning ? await verifyPlanningCommitment(entries, env) : undefined;
    if (supplier?.checkEvidence) await supplier.checkEvidence(entries, env, observer);
    assert.equal(audit.chainStatus, 'CHAIN_COMPLETE');
    assert.equal(quote.outcomeHash, entries.find(e => e.type === 'outcome' && e.index === 0).receipt.outcomeHash);
    const last = transactions.at(-1);
    const block = await env.provider.getBlock(last.block);
    assert.ok(block.transactions.includes(last.hash));
    const consensus = rpcUrl ? await confirmBlock(mode, last.block, block.hash) : null;
    const report = { ...header, type: 'phase5', journal, quote: quote.result, audit, observations, planningProof,
      transactions, consensus, postRevocationDecision: 'BLOCK', finishedAt: new Date().toISOString() };
    writeFileSync(join(output, 'phase5-' + mode + '.json'), JSON.stringify(report, null, 2) + '\n');
    return report;
  } finally {
    clearTimeout(timer);
    for (const { child } of agents) if (child.connected) child.disconnect();
    await env.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] === 'replay') {
    console.log(await auditJournal(readJournal(process.argv[3])));
  } else {
    const report = await run(process.argv[2]);
    console.log(report.mode, report.processes, report.quote, report.audit.chainStatus,
      report.transactions.length, 'transactions', report.journal);
  }
}
