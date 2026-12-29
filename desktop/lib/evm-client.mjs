import { BrowserProvider, ContractFactory, JsonRpcProvider, Wallet } from 'ethers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileContracts } from './compiler.mjs';

/**
 * Connect to an external Besu/EVM JSON-RPC node (if rpcUrl is supplied)
 * or launch an in-memory Ganache EVM for Prototype 2 evaluation.
 */
export async function createEvmEnvironment({ rpcUrl = process.env.BESU_RPC_URL, keyDir = process.env.BESU_KEY_DIR } = {}) {
  let eip1193Provider = null;
  let provider;

  let signers;
  if (rpcUrl) {
    if (!keyDir) throw Error('BESU_KEY_DIR must point to the initialized network directory');
    const { config, extraData } = JSON.parse(readFileSync(join(keyDir, 'genesis.json')));
    provider = new JsonRpcProvider(rpcUrl, config.chainId, { cacheTimeout: -1, pollingInterval: 500 });
    try {
      const genesis = await provider.send('eth_getBlockByNumber', ['0x0', false]);
      if (genesis?.extraData !== extraData || Number(await provider.send('eth_chainId', [])) !== config.chainId) {
        throw Error('RPC network differs from local genesis');
      }
      signers = ['owner', 'supplier', 'carrier'].map(name =>
        new Wallet('0x' + readFileSync(join(keyDir, name + '.key'), 'utf8').trim(), provider));
      for (const signer of signers) {
        if (await provider.getBalance(signer.address) === 0n) throw Error('Unfunded signer ' + signer.address);
      }
    } catch (error) {
      provider.destroy();
      throw error;
    }
  } else {
    const { default: ganache } = await import('ganache');
    eip1193Provider = ganache.provider({
      logging: { quiet: true },
      wallet: { totalAccounts: 6, defaultBalance: 1000 },
      chain: { chainId: 1337 },
    });
    provider = new BrowserProvider(eip1193Provider);
    signers = await Promise.all([0, 1, 2].map(i => provider.getSigner(i)));
  }
  const [signer, signerB, signerC] = signers;

  async function close() {
    provider.destroy();
    await eip1193Provider?.disconnect();
  }

  try {
    const compiled = compileContracts();

    const registryFactory = new ContractFactory(
      compiled.AgentCapabilityRegistry.abi,
      compiled.AgentCapabilityRegistry.bytecode,
      signer
    );
    const registry = await registryFactory.deploy();
    await registry.waitForDeployment();
    const registryAddr = await registry.getAddress();

    const grantFactory = new ContractFactory(
      compiled.SessionGrantContract.abi,
      compiled.SessionGrantContract.bytecode,
      signer
    );
    const grantContract = await grantFactory.deploy(registryAddr);
    await grantContract.waitForDeployment();
    const grantAddr = await grantContract.getAddress();

    const auditFactory = new ContractFactory(
      compiled.AuditAnchorContract.abi,
      compiled.AuditAnchorContract.bytecode,
      signer
    );
    const auditContract = await auditFactory.deploy(grantAddr);
    await auditContract.waitForDeployment();
    const auditAddr = await auditContract.getAddress();

    return {
      provider,
      signers: { owner: signer, supplier: signerB, carrier: signerC },
      addresses: { registry: registryAddr, grant: grantAddr, audit: auditAddr },
      contracts: { registry, grantContract, auditContract },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
