import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const __dirname = dirname(fileURLToPath(import.meta.url));
const contractsDir = resolve(__dirname, '../contracts');

let cachedCompiled = null;

/**
 * Compile SC-A2A Solidity smart contracts with solc (cached across calls).
 */
export function compileContracts() {
  if (cachedCompiled) return cachedCompiled;
  const files = [
    'AgentCapabilityRegistry.sol',
    'SessionGrantContract.sol',
    'AuditAnchorContract.sol',
  ];

  const sources = {};
  for (const name of files) {
    sources[name] = { content: readFileSync(resolve(contractsDir, name), 'utf8') };
  }

  const input = {
    language: 'Solidity',
    sources,
    settings: {
      viaIR: true,
      evmVersion: 'paris',
      optimizer: { enabled: true, runs: 200 },
      outputSelection: {
        '*': {
          '*': ['abi', 'evm.bytecode.object'],
        },
      },
    },
  };

  function findImports(importPath) {
    const normalized = importPath.replace(/^\.\//, '');
    if (sources[normalized]) {
      return { contents: sources[normalized].content };
    }
    return { error: `Import not found: ${importPath}` };
  }

  const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
  const errors = (output.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length > 0) {
    throw new Error(`Solidity compilation errors:\n${errors.map((e) => e.formattedMessage).join('\n')}`);
  }

  cachedCompiled = {
    AgentCapabilityRegistry: {
      abi: output.contracts['AgentCapabilityRegistry.sol'].AgentCapabilityRegistry.abi,
      bytecode: '0x' + output.contracts['AgentCapabilityRegistry.sol'].AgentCapabilityRegistry.evm.bytecode.object,
    },
    SessionGrantContract: {
      abi: output.contracts['SessionGrantContract.sol'].SessionGrantContract.abi,
      bytecode: '0x' + output.contracts['SessionGrantContract.sol'].SessionGrantContract.evm.bytecode.object,
    },
    AuditAnchorContract: {
      abi: output.contracts['AuditAnchorContract.sol'].AuditAnchorContract.abi,
      bytecode: '0x' + output.contracts['AuditAnchorContract.sol'].AuditAnchorContract.evm.bytecode.object,
    },
  };
  return cachedCompiled;
}
