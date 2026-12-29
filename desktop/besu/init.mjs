import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

const { Wallet, encodeRlp } = createRequire(import.meta.url)('ethers');
const template = JSON.parse(readFileSync(new URL('./genesis.json', import.meta.url)));
export const local = process.env.A2A_STATE;

export function initialize(mode = 'single', root = local) {
  if (!['single', 'four', 'docker'].includes(mode)) throw Error('Select single, four or docker');
  const count = mode === 'single' ? 1 : 4;
  const dir = join(root, mode);
  const config = join(dir, 'genesis.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  function wallet(name) {
    const file = join(dir, name);
    if (!existsSync(file) && !existsSync(config)) {
      writeFileSync(file, Wallet.createRandom().privateKey.slice(2), { flag: 'wx', mode: 0o600 });
    }
    return new Wallet('0x' + readFileSync(file, 'utf8').trim());
  }
  const signers = ['owner', 'supplier', 'carrier'].map(name => wallet(name + '.key').address);
  const nodes = Array.from({ length: count }, (_, i) => wallet('node' + i + '.key'));
  const validators = nodes.map(n => n.address.toLowerCase()).sort();
  const genesis = {
    ...template,
    alloc: Object.fromEntries(signers.map(a => [a.slice(2).toLowerCase(), { balance: '0x3635c9adc5dea00000' }])),
    extraData: encodeRlp(['0x' + '00'.repeat(32), validators, [], '0x', []]),
  };
  const json = JSON.stringify(genesis, null, 2) + '\n';
  if (!existsSync(config)) writeFileSync(config, json, { flag: 'wx' });
  if (readFileSync(config, 'utf8') !== json) throw Error('Genesis/key mismatch. Preserve existing network data and use a fresh directory.');
  const peers = nodes.map((n,i) => {
    const endpoint = mode === 'docker' ? '172.29.44.' + (11 + i) + ':30303' : '127.0.0.1:' + (30303 + i);
    return 'enode://' + n.signingKey.publicKey.slice(4) + '@' + endpoint;
  });
  for (let i = 0; i < count; i++) {
    const file = join(dir, 'peers' + i + '.json');
    const entries = JSON.stringify(peers.filter((_,j) => i !== j), null, 2);
    if (!existsSync(file)) writeFileSync(file, entries, { flag: 'wx' });
    if (readFileSync(file,'utf8') !== entries) throw Error('Unexpected peer list in ' + file);
  }
  return { dir, count, validators, signers, chainId: genesis.config.chainId };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(initialize(process.argv[2]));
}
