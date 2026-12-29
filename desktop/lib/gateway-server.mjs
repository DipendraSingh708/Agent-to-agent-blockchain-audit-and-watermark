import http from 'node:http';
import { ScA2aGateway } from './gateway.mjs';
import { evaluateMultiHopChain } from './completeness-checker.mjs';

/**
 * Live HTTP/JSON-RPC organizational gateway wrapper for Prototype 3.
 * Connects to either local EVM or Hyperledger Besu QBFT via BESU_RPC_URL.
 */
export function startGatewayServer({ port = 4001, gateway, keyRegistry, taskInventory, reviewerTimes }) {
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 1048576) throw new Error('Request exceeds 1 MiB');
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (req.url === '/a2a/enforce') {
        const { grantId, eventType, payload, delegationPath } = body;
        const result = await gateway.enforceEvent({ grantId, eventType, payload, delegationPath });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (req.url === '/audit/evaluate-chain') {
        // Reviewer-owned maps must be populated independently of the audit request.
        const expectedTaskIds = taskInventory?.get(body.chainId);
        if (!Array.isArray(expectedTaskIds) || !expectedTaskIds.length || !reviewerTimes) {
          throw new Error('Missing reviewer inventory or arrival log');
        }
        const result = await evaluateMultiHopChain({
          expectedTaskIds, reviewerTimes,
          chainId: body.chainId,
          hops: body.hops,
          keyRegistry,
          evaluationTime: new Date().toISOString(),
          auditContract: gateway.auditContract,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unknown endpoint' }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

export { ScA2aGateway };
