// Run in desktop after npm ci. The public site only needs deployment bytecode
// and method selectors. Match the optimizer and EVM target of lib/compiler.mjs.
import {readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const requireFrom = createRequire(import.meta.url);
const solc = requireFrom('solc');
const names = ['AgentCapabilityRegistry','SessionGrantContract','AuditAnchorContract'];
const sources = Object.fromEntries(names.map(name=>[name+'.sol',{content:readFileSync(new URL('./contracts/'+name+'.sol',import.meta.url),'utf8').replaceAll('\r\n','\n')}]));
const settings = {
  viaIR:true,evmVersion:'paris',optimizer:{enabled:true,runs:200},
  outputSelection:{'*':{'*':['evm.bytecode.object','evm.methodIdentifiers']}}
};
const output=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources,settings})));
for(const error of output.errors||[])if(error.severity==='error')throw Error(error.formattedMessage);
const bundle={compiler:solc.version(),selectors:{}};
for(const name of names){
  const {bytecode,methodIdentifiers}=output.contracts[name+'.sol'][name].evm;
  bundle[name]='0x'+bytecode.object;
  for(const [sig,id] of Object.entries(methodIdentifiers)){
    const method=sig.split('(')[0];
    if(bundle.selectors[method])throw Error('Overloaded method '+method);
    bundle.selectors[method]='0x'+id;
  }
}
writeFileSync(new URL('../site/contracts.json',import.meta.url),JSON.stringify(bundle,null,2)+'\n');
