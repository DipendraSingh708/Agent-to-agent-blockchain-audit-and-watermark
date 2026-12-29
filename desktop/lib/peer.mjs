import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { keccakHash, signJcsPayload, verifyJcsSignature } from './jcs-keccak.mjs';

const protocol = 'a2a-demo-v1';
const maxAge = 120_000;
const limit = 64 * 1024;

// Public keys come from the supervisor's private IPC channels, never from a peer request.
export function createPeer({ name, privateKeyPem, registry, session, clock = Date.now }) {
  const seen = new Map();
  function seal(to, action, body, replyTo = null) {
    const payload = { protocol, session, from: name, to, action, nonce: randomUUID(),
      issuedAt: clock(), replyTo, body };
    return { payload, signature: signJcsPayload(payload, privateKeyPem) };
  }

  function open(message, from, action, request = null) {
    const p = message?.payload;
    const now = clock();
    if (!Number.isSafeInteger(now) || !p || !registry.has(from) || p.from !== from || p.to !== name ||
        p.protocol !== protocol || p.session !== session || p.action !== action ||
        p.replyTo !== (request ? keccakHash(request.payload) : null) ||
        !Number.isSafeInteger(p.issuedAt) || now - p.issuedAt > maxAge || p.issuedAt > now + 5000 ||
        typeof p.nonce !== 'string' || p.nonce.length !== 36 ||
        !verifyJcsSignature(p, message.signature, registry.get(from))) {
      throw Error('Peer authentication failed');
    }
    for (const [id, expiry] of seen) if (expiry < now) seen.delete(id);
    const key = from + '/' + p.nonce;
    if (seen.has(key)) throw Error('Repeated message');
    if (seen.size >= 2048) throw Error('Replay cache full');
    seen.set(key, p.issuedAt + maxAge);
    return p.body;
  }

  async function call(peer, port, action, data, transcript) {
    const request = seal(peer, action, data);
    const response = await fetch('http://127.0.0.1:' + port + '/task', {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request), signal: AbortSignal.timeout(maxAge),
    });
    if (!response.ok) throw Error(peer + ' rejected ' + action + ' (' + response.status + ')');
    const reply = await readMessage(response.body);
    const body = open(reply, peer, action + '.reply', request);
    transcript?.push({ request, reply });
    return body;
  }

  return { seal, open, call };
}

// Verify the signed handshake independently of the two participating processes.
export function verifyHandshake({ request, reply }, terms, registry, reviewedAt) {
  const common = { registry, session: terms.caseOrChainId, clock: () => Date.parse(reviewedAt) };
  const { requesterId, providerId } = terms;
  const provider = createPeer({ ...common, name: providerId });
  const requester = createPeer({ ...common, name: requesterId });
  provider.open(request, requesterId, 'hello');
  const { challenge } = requester.open(reply, providerId, 'hello.reply', request);
  if (typeof challenge !== 'string' || challenge.length !== 36) throw Error('Invalid challenge');
  return challenge;
}

async function readMessage(stream) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw Error('Message too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function listen(peer, requester, perform) {
  let challenge;
  let used = false;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/task') return res.writeHead(404).end();
    try {
      const message = await readMessage(req);
      const action = message?.payload?.action;
      if (!['hello', 'perform'].includes(action) || used) throw Error('Unexpected request');
      const data = peer.open(message, requester, action);
      let body;
      if (action === 'hello') {
        challenge = randomUUID();
        body = { challenge };
      } else {
        if (!challenge || challenge !== data.challenge) throw Error('Challenge mismatch');
        used = true; // Reserve the single authorized task before any asynchronous work.
        body = await perform(data);
      }
      const reply = peer.seal(requester, action + '.reply', body, keccakHash(message.payload));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply));
    } catch {
      res.writeHead(403).end();
    }
  });
  server.requestTimeout = 15000;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
