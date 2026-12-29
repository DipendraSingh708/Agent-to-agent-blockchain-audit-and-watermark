import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { replay } from './lib/replay.mjs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
if (!process.env.A2A_HOME) throw Error('Set A2A_HOME to the A2A-Audit directory containing datasets and results. See desktop/README.md.');
const home = process.env.A2A_HOME = resolve(process.env.A2A_HOME);
if (!await stat(join(home, 'datasets')).then(s=>s.isDirectory(),()=>false)) throw Error('Missing datasets directory in A2A_HOME.');
process.env.A2A_STATE = resolve(process.env.A2A_STATE || join(homedir(),'.a2a-audit','network'));
await mkdir(join(home, 'results', 'validation'), {recursive:true});
const asset = name => new URL(name, import.meta.url);
const host = '127.0.0.1';
const port = Number(process.env.A2A_PRODUCT_PORT ?? 8781);
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid A2A_PRODUCT_PORT');
const origin = 'http://' + host + ':' + port;
const seeds = ['101', '202', '303'];
const suites = ['delivery','p2p','om'];
const jobs = new Map([
  ['bpi', ['bpi.mjs']],
  ['besu', ['besu.mjs']],
  ['deadlines', ['jobs/service-replay.mjs']],
  ['regression', ['--test','--test-concurrency=1','tests/*.test.mjs']],
  ['features-live', ['jobs/run.mjs','ganache','24']],
  ['features-external', ['jobs/external-benchmark.mjs']],
  ['features-check', ['jobs/verify-saved.mjs']],
  ['dashboard', ['jobs/verify-dashboard.mjs']],
  ['verify', ['verify-benchmarks.mjs']],
]);
const assets = new Map([
  ['/', [asset('index.html'), 'text/html; charset=utf-8']],
  ['/style.css', [asset('style.css'), 'text/css; charset=utf-8']],
  ['/app.js', [asset('app.js'), 'text/javascript; charset=utf-8']],
  ['/roc.svg', [join(root, 'baselines/a2a-replay-roc.svg'), 'image/svg+xml']],
]);
const scenarios = new Set(['complete', 'single', 'missing']);
const history = [];
let active = null;

function runJob(id) {
  const args = jobs.get(id);
  const run = { id, startedAt: new Date().toISOString(), status: 'running',
    output: '$ node ' + args.join(' ') + '\n\n' };
  active = run;
  const env = { ...process.env, BESU_RPC_URL: '' };
  // This project's Node build can run Ganache with its bundled JavaScript transport.
  if (id !== 'verify') env.UWS_USE_FALLBACK = '1';
  const child = spawn(process.execPath, args, {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  function append(chunk) {
    run.output = (run.output + chunk).slice(-120_000);
  }
  let transportNoticeShown = false;
  for (const stream of [child.stdout, child.stderr]) {
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    lines.on('line', line => {
      if (line.includes('Using µWS fallback implementation due to UWS_USE_FALLBACK environment flag')) {
        if (!transportNoticeShown) {
          append('Ganache is using its JavaScript transport for local testing.\n');
          transportNoticeShown = true;
        }
        return;
      }
      append(line + '\n');
    });
  }
  child.once('error', error => append(error.message + '\n'));
  child.once('close', async (code, signal) => {
    run.status = code === 0 ? 'passed' : 'failed';
    run.code = code;
    run.signal = signal;
    run.finishedAt = new Date().toISOString();
    history.unshift(run);
    active = null;
    history.length = Math.min(history.length, 12);
  });
  return run;
}

async function readJSON(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function inspectScenario(id) {
  const { auditJournal } = await import('./lib/reviewer.mjs');
  const folder = join(root, 'fixtures');
  const report = await readJSON(join(folder, 'phase5-ganache.json'));
  if (!/^phase5-ganache-[0-9a-f-]+\.jsonl$/.test(report.journal)) throw new Error('Invalid journal name');
  const journal = (await readFile(join(folder, report.journal), 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
  const entries = journal.filter(entry => {
    if (entry.index !== 1 || id === 'complete') return true;
    if (entry.type === 'acknowledge') return false;
    return id !== 'missing' || entry.type !== 'outcome';
  });
  const audit = await auditJournal(entries, null, report.deadlineAt);
  return {
    verdict: audit.chainStatus, deadlineAt: report.deadlineAt, brokenAtHop: audit.brokenAtHop,
    sourceFinishedAt: report.finishedAt,
    hops: audit.hopResults.map((hop, index) => ({
      name: hop.hopName, status: hop.status, reason: hop.reason,
      reporters: hop.presentParties ?? [], missing: hop.missingParties ?? [],
      evidence: entries.filter(entry => entry.index === index).map(entry => ({
        type: entry.type, sender: entry.sender, receivedAt: entry.receivedAt,
        root: entry.root, eventCount: entry.entries?.length,
      })),
    })),
  };
}

let benchmarkPromise;
async function computeBenchmark() {
  const totals = Object.fromEntries(['local', 'receipts', 'full'].map(key => [key, { tp: 0, fp: 0, tn: 0, fn: 0 }]));
  const datasets = {};
  for (const name of suites) {
    datasets[name] = 0;
    for (const seed of seeds) {
      for (const row of replay(name,seed)) {
        datasets[name]++;
        if (name === 'om') continue;
        for (const [key, stat] of Object.entries(totals)) {
          const predicted = row.predictions[key].detectedProblem;
          if (typeof predicted !== 'boolean' || typeof row.problem !== 'boolean') throw new Error('Missing replay label');
          stat[row.problem ? predicted ? 'tp' : 'fn' : predicted ? 'fp' : 'tn']++;
        }
      }
    }
  }
  const methods = Object.entries(totals).map(([id, stat]) => {
    const { tp, fp, tn, fn } = stat;
    return { id, ...stat, accuracy: (tp + tn) / (tp + fp + tn + fn),
      auc: (1 + tp / (tp + fn) - fp / (fp + tn)) / 2 };
  });
  return { datasets, methods };
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

async function handle(req, res) {
  res.setHeader('X-A2A-App','unified-audit');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  if (req.headers.host !== host + ':' + port) return json(res, 403, { error: 'Open the app at ' + origin });
  const url = new URL(req.url, origin);
  if (req.method === 'GET' && assets.has(url.pathname)) {
    const [file, mime] = assets.get(url.pathname);
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': mime }).end(data);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/benchmark') {
    benchmarkPromise ??= computeBenchmark().catch(error => { benchmarkPromise = null; throw error; });
    return json(res, 200, await benchmarkPromise);
  }
  if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, { active, history });
  if (req.method === 'GET' && url.pathname === '/api/features') {
    const { latestLive } = await import('./lib/archive.mjs');
    const live = await latestLive();
    const external = await readJSON(join(process.env.A2A_HOME,'results/external/report.json')).catch(err=>{
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    const optional = async path => readJSON(join(process.env.A2A_HOME,path)).catch(error=>{
      if(error.code==='ENOENT') return null;
      throw error;
    });
    const delivery = await optional('results/validation/service-replay.json');
    const bpi = await optional('results/validation/bpi.json');
    return json(res,200,{live,external,delivery:delivery?.summary,bpi});
  }
  if (req.method === 'POST') {
    if (req.headers.origin !== origin || req.headers['x-a2a-local'] !== '1') {
      return json(res, 403, { error: 'Start runs from the local dashboard.' });
    }
    const id = url.pathname.split('/').at(-1);
    if (url.pathname === '/api/scenario/' + id && scenarios.has(id)) return json(res, 200, await inspectScenario(id));
    if (url.pathname === '/api/run/' + id && jobs.has(id)) {
      if (active && !active.finishedAt) return json(res, 409, { error: 'A test is already running.' });
      return json(res, 202, runJob(id));
    }
  }
  return json(res, 404, { error: 'This test or page was not found.' });
}

const server = createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error(error);
    json(res, error.code === 'ENOENT' ? 404 : 500, {
      error: error.code === 'ENOENT' ? 'A required result file is missing. Check the project setup.' : 'The checker could not complete this request. See the server terminal.',
    });
  });
});
function showApp(){
  console.log('A2A Audit • '+origin+'  |  Press Ctrl+C to stop.');
  if(process.platform==='win32' && process.argv.includes('--open')) spawn('explorer.exe',[origin],{windowsHide:true,stdio:'ignore'}).unref();
}
server.on('error',async error=>{
  if(error.code==='EADDRINUSE'){
    const current=await fetch(origin+'/api/status',{signal:AbortSignal.timeout(2000)}).catch(()=>null);
    if(current?.headers.get('x-a2a-app')==='unified-audit') return showApp();
  }
  console.error('Unable to start the app.',error.message);
  process.exitCode=1;
});
server.listen(port,host,showApp);
