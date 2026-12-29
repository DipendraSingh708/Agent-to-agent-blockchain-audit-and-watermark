import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {writeFile} from 'node:fs/promises';
const mode='single';
const host='127.0.0.1';
for (const port of [8545,30303]) {
  const probe=createServer();
  probe.listen(port,host);
  await once(probe,'listening').catch(()=>{throw Error('Local port '+port+' is in use. Stop the other blockchain before testing Besu.')});
  await new Promise(resolve=>probe.close(resolve));
}
function launch(...args) {
  return spawn(process.execPath,args,{stdio:'inherit',windowsHide:true});
}
const node=launch('besu/run.mjs',mode);
const ended=once(node,'close');
try {
  const deadline=Date.now()+120000;
  console.log('Starting the local validator.');
  while(true){
    if(node.exitCode!==null||node.signalCode) throw Error('Besu stopped during startup. See the validator log.');
    const reply=await fetch('http://127.0.0.1:8545/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:1,jsonrpc:'2.0',method:'eth_blockNumber',params:[]}),signal:AbortSignal.timeout(2000)}).then(r=>r.json()).catch(()=>null);
    if(Number(reply?.result)>0) break;
    if(Date.now()>deadline) throw Error('Besu did not start within two minutes.');
    await sleep(1000);
  }
  for(const args of [['jobs/run.mjs',mode,'1'],['jobs/verify-besu.mjs',mode]]) {
    if(args[0]==='jobs/verify-besu.mjs') console.log('Checking validator receipts');
    const [code]=await once(launch(...args),'close');
    if(code!==0) throw Error('Besu check did not finish successfully.');
  }
} finally {
  if(node.exitCode===null && !node.signalCode) await writeFile(process.env.A2A_STATE+'/'+mode+'/control','stop');
  await ended;
}
