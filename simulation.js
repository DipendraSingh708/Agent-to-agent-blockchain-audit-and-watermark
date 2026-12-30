// The three agents and their receipt store share a browser process. Their
// ephemeral signatures are checked here. An optional Ganache provider records
// the same two handoffs on an isolated test chain inside this browser.
const roles = ['Buyer', 'Supplier', 'Carrier'];
const minimum = 16;
const version = 'supplier-rlnc-v1';
const schedules = [['price-items', 'request-shipping'], ['request-shipping', 'price-items']];
const encoder = new TextEncoder();
const encode = value => encoder.encode(JSON.stringify(value));
const signing = { name:'ECDSA', hash:'SHA-256' };

function check(ok, reason) {
  if (!ok) throw Error(reason);
}

async function digest(payload) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encode(payload)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function signAndVerify(agent, message) {
  const signature = await crypto.subtle.sign(signing, agent.privateKey, encode(message));
  check(await crypto.subtle.verify(signing, agent.publicKey, signature, encode(message)),
    'The signature did not match the message.');
}

// Same task-specific action choice as the desktop supplier planner.
async function packet(key, taskId) {
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encode([version, taskId])));
  return { coefficients:bytes[0], pad:bytes[1] & 1 };
}

function choice({coefficients, pad}, id) {
  let n = coefficients & id;
  n ^= n >> 4;
  n ^= n >> 2;
  return ((n ^ (n >> 1)) & 1) ^ pad;
}

// Decode only from the surviving action sequences and the run key. The
// expected supplier ID is used later to assess the result.
async function recoverySweep(traces, key) {
  const seen = new Set();
  const observations = [];
  for (const trace of traces) {
    check(!seen.has(trace.taskId), 'Duplicate task.');
    seen.add(trace.taskId);
    const bit = schedules.findIndex(s => s.every((action, i) => trace.actions[i] === action));
    check(trace.version === version && trace.actions.length === 2 && bit >= 0, 'Invalid action order.');
    observations.push({ packet:await packet(key, trace.taskId), bit });
  }
  const sweep = [];
  for (let lost = 0; lost <= observations.length; lost++) {
    const retained = observations.slice(lost);
    const candidates = Array.from({length:256}, (_, id) => id)
      .filter(id => retained.every(item => choice(item.packet, id) === item.bit));
    const records = retained.length;
    const status = !candidates.length ? 'inconsistent' : candidates.length > 1 ? 'ambiguous' :
      records < minimum ? 'insufficient' : 'recovered';
    sweep.push({ lost, records, status, candidates:candidates.length,
      id:status === 'recovered' ? candidates[0] : null });
  }
  return sweep;
}

export function review(reports, deadline, now) {
  let single = false;
  for (const index of [0, 1]) {
    const records = reports.filter(r => r.index === index);
    if (records.length === 0) return { index, status:now < deadline ? 'CHAIN_PENDING' : 'CHAIN_UNRESOLVED_AT_DEADLINE' };
    if (records.length === 1) single = true;
    else check(records[0].hash === records[1].hash && records[0].signer !== records[1].signer,
      'The parties disagree about the result.');
  }
  return { status:single ? 'CHAIN_RECOVERED_SINGLE_PARTY' : 'CHAIN_COMPLETE' };
}

async function processOrder(order, agents, key, expectedId, chain, stage) {
  const session = crypto.randomUUID();
  const deadline = Date.now() + 600000;
  const deadlineAt = new Date(deadline).toISOString();
  const ledger=await chain?.begin(session,order,deadlineAt);
  await stage('request');
  const grants = [{active:true, parent:null}, {active:true, parent:0}];
  const allowed = index => grants[index].active &&
    (grants[index].parent === null || allowed(grants[index].parent));
  const reports = [], store = [];
  const accept = async index => {
    check(allowed(index), 'The requested action is no longer permitted.');
    const terms = { session, taskId:session + (index ? '/delivery' : '/purchase'), order,
      requester:roles[index], provider:roles[index+1], deadlineAt };
    await Promise.all([index, index+1].map(i => signAndVerify(agents[i], terms)));
    await ledger?.accept(index,terms);
    return terms;
  };
  const receive = async (index, terms, result) => {
    const receipt = { terms, result, occurredAt:new Date().toISOString() };
    const hash = await digest(receipt);
    await signAndVerify(agents[index+1], receipt);
    reports.push({ index, signer:terms.provider, hash });
    // Record local storage time before the receiver acknowledges the result.
    store[index] = { index, receiver:terms.requester, hash, storedAt:new Date().toISOString(), deadlineAt };
    await signAndVerify(agents[index], receipt);
    reports.push({ index, signer:terms.requester, hash:await digest(receipt) });
    await ledger?.outcome(index,hash);
    return hash;
  };
  const purchase = await accept(0);
  const taskId = purchase.taskId;
  const actions = [...schedules[choice(await packet(key, taskId), expectedId)]];
  let subtotal, shipping, deliveryReceipt;
  for (const action of actions) {
    if (action === 'price-items') subtotal = 150 * order.quantity;
    else {
      const delivery = await accept(1);
      shipping = 25 * order.quantity;
      deliveryReceipt = await receive(1, delivery, { shipping });
    }
  }
  const trace = { version, taskId, actions };
  await signAndVerify(agents[1], trace);
  const planHash=await digest(trace);
  const commitment = ledger ? await ledger.plan(planHash) : { status:'SIGNED', digest:planHash };
  const quote = subtotal + shipping;
  await receive(0, purchase, { quote, shipping, deliveryReceipt });
  await stage('review');
  const transactions=await ledger?.revoke();
  grants[0].active = false;
  const afterRevocation = allowed(1) ? 'ALLOW' : 'BLOCK';
  check(afterRevocation === 'BLOCK', 'The delegated permission remained active.');
  const observations = store.map(item => ({ ...item,
    status:Date.parse(item.storedAt) <= deadline ? 'ON_TIME' : 'LATE' }));
  const chainStatus = review(reports, deadline, Date.now()).status;
  check(chainStatus === 'CHAIN_COMPLETE', 'A receipt is missing.');
  // Evaluate hypothetical clock times for the missing-report examples only.
  const deadlines = [0,1].map(index => {
    const one = reports.filter(r => r.index !== index || r.signer !== roles[index]);
    const neither = reports.filter(r => r.index !== index);
    const single = review(one, deadline, deadline).status;
    const before = review(neither, deadline, deadline - 1).status;
    const missing = review(neither, deadline, deadline);
    check(single === 'CHAIN_RECOVERED_SINGLE_PARTY' && before === 'CHAIN_PENDING' &&
      missing.index === index && missing.status === 'CHAIN_UNRESOLVED_AT_DEADLINE', 'Missing report check failed.');
    return { index, identified:missing.index, single, before, missing:missing.status, independent:observations[index].status };
  });
  return { trace, record:{ session, order, actions, quote, chainStatus, commitment, afterRevocation, observations, deadlines,transactions } };
}

export async function simulate(orders, progress = () => {}, chain=null, stage=()=>{}) {
  check(globalThis.crypto?.subtle && crypto.randomUUID, 'Use HTTPS or localhost for browser signatures.');
  check(Array.isArray(orders) && orders.length === 24, 'Choose 24 orders for this simulation.');
  const sample = orders.map(({part,quantity}) => {
    check(typeof part === 'string' && part.trim() && Number.isSafeInteger(quantity) &&
      quantity > 0 && Number.isSafeInteger(175 * quantity), 'Invalid purchase order.');
    return {part, quantity};
  });
  const agents = await Promise.all(roles.map(() => crypto.subtle.generateKey(
    {name:'ECDSA', namedCurve:'P-256'}, false, ['sign','verify'])));
  const key = await crypto.subtle.generateKey({name:'HMAC', hash:'SHA-256', length:256}, false, ['sign']);
  const expectedId = crypto.getRandomValues(new Uint8Array(1))[0];
  const traces = [], sessions = [];
  for (const order of sample) {
    const index=sessions.length+1;
    await stage(index,'setup',order);
    const {trace, record} = await processOrder(order, agents, key, expectedId,chain,phase=>stage(index,phase,order));
    traces.push(trace);
    sessions.push(record);
    await progress(sessions.length,record);
  }
  const sweep = await recoverySweep(traces, key);
  return { network:'browser', engine:chain?'Ganache':'Web Crypto', count:sessions.length, available:sample.length, minimum, expectedId, sweep,
    sessions, finishedAt:new Date().toISOString(), recovered:sweep[0].id === expectedId };
}
