import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile, mkdir } from 'node:fs/promises';
import { latestLive, readSession } from '../lib/archive.mjs';
import { verifyPlanningCommitment } from '../lib/planning-proof.mjs';
import { auditJournal } from '../lib/reviewer.mjs';
import { compileContracts } from '../lib/compiler.mjs';
import { idToBytes32 } from '../lib/jcs-keccak.mjs';

const { Contract, JsonRpcProvider } = createRequire(import.meta.url)('ethers');
const network = process.argv[2] ?? 'four';
assert.ok(['single','four'].includes(network));
const report = (await latestLive())[network];
assert.ok(report, 'Complete a Besu run first');
const portNumbers = network==='single'?[8545]:[8545,8546,8547,8548];
const compiled = compileContracts();
const checks = await Promise.all(portNumbers.map(async port=>{
  const provider = new JsonRpcProvider('http://127.0.0.1:'+port,1337,{cacheTimeout:-1,batchMaxCount:20});
  try {
    let receipts = 0;
    for (const [index,session] of report.sessions.entries()) {
      const {entries} = readSession(report,index);
      const {height,hash} = session.consensus;
      assert.equal((await provider.getBlock(height))?.hash,hash);
      const txs = entries.filter(e=>e.type==='transaction');
      assert.equal(txs.length,17);
      await Promise.all(txs.map(async tx=>{
        const r = await provider.getTransactionReceipt(tx.hash);
        assert.equal(r?.status,1);
        assert.equal(r.blockNumber,tx.block);
        assert.equal(r.from,tx.from);
        receipts++;
      }));
      const addresses = entries[0].addresses;
      const contracts = {
        registry: new Contract(addresses.registry, compiled.AgentCapabilityRegistry.abi,provider),
        grantContract: new Contract(addresses.grant,compiled.SessionGrantContract.abi,provider),
        auditContract: new Contract(addresses.audit,compiled.AuditAnchorContract.abi,provider),
      };
      const [proof, audit, active] = await Promise.all([
        verifyPlanningCommitment(entries,{contracts,provider}),
        auditJournal(entries,contracts.auditContract,entries[0].deadlineAt),
        contracts.grantContract.isGrantActive(idToBytes32(session.session+'/grant/delivery')),
      ]);
      assert.equal(active,false);
      assert.deepEqual(proof,session.commitment);
      assert.equal(audit.chainStatus,'CHAIN_COMPLETE');
    }
    return {port,receipts,verifiedPlans:report.count,hops:report.count*2};
  } finally {provider.destroy();}
}));
const output = new URL('validation/', resultsRoot);
await mkdir(output,{recursive:true});
const checkedAt = new Date().toISOString();
await writeFile(new URL('besu-'+network+'-'+checkedAt.replace(/[:.]/g,'-')+'.json',output),
  JSON.stringify({runId:report.runId,checkedAt,checks},null,2)+'\n');
console.table(checks);
