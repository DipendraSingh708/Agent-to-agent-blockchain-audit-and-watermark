// The web build is the same pinned Ganache distribution as desktop/package-lock.json.
// Use an isolated in-memory provider. Never query a browser wallet or an external RPC.
const integrity='sha384-7ZJuPSJycTVhi/25CY7DMzaD94WbBbDu4G0f8YzNRISN1guhFB9NpF8UlXf7ul6Y';
function loadProvider(){
  if(globalThis.Ganache)return Promise.resolve(globalThis.Ganache);
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const timer=setTimeout(()=>{script.remove();reject(Error('The Ganache download timed out.'))},30000);
    script.integrity=integrity;script.crossOrigin='anonymous';
    script.src='https://cdn.jsdelivr.net/npm/ganache@7.9.2/dist/web/ganache.min.js';
    script.onload=()=>{clearTimeout(timer);resolve(globalThis.Ganache)};
    script.onerror=()=>{clearTimeout(timer);script.remove();reject(Error('The browser could not load Ganache. Check your connection and retry.'))};
    document.head.append(script);
  });
}
function expect(ok,what){if(!ok)throw Error('Ganache could not verify '+what)}
function word(value){
  const text=typeof value==='number'?value.toString(16):value.replace(/^0x/,'');
  expect(/^[a-f0-9]{1,64}$/i.test(text),'a contract argument');
  return text.toLowerCase().padStart(64,'0');
}
const encode=(...args)=>args.map(word).join('');
const utf8=new TextEncoder();
async function digest(value){
  const bytes=await crypto.subtle.digest('SHA-256',utf8.encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}

export async function openChain(){
  const [Ganache,artifacts]=await Promise.all([loadProvider(),fetch('./contracts.json').then(r=>{
    if(!r.ok)throw Error('Could not load the smart contracts.');
    return r.json();
  })]);
  const provider=Ganache.provider({logging:{quiet:true},wallet:{totalAccounts:3},chain:{chainId:1337},miner:{instamine:'eager'}});
  const rpc=(method,...params)=>provider.request({method,params});
  const close=()=>provider.disconnect();
  let accounts;
  try{accounts=await rpc('eth_accounts')}catch(error){await close();throw error}
  const [owner]=accounts;
  // The application contracts use static ABI words, with a single empty metadata
  // string in registerCapability. Selectors and bytecode come from the Solidity compiler.
  const callData=(name,...args)=>artifacts.selectors[name]+encode(...args);
  async function read(to,method,...args){
    const value=await rpc('eth_call',{from:owner,to,data:callData(method,...args)},'latest');
    expect(/^0x([a-f0-9]{64})+$/i.test(value),method+' response');
    return value.slice(2).toLowerCase().match(/.{64}/g);
  }
  async function begin(session,order,deadlineAt){
    const receipts=[];
    async function send(action,data,to=null,from=owner){
      const tx={from,data,gas:'0x5b8d80'};
      if(to)tx.to=to;
      const hash=await rpc('eth_sendTransaction',tx);
      const receipt=await rpc('eth_getTransactionReceipt',hash);
      expect(receipt?.status==='0x1'&&receipt.transactionHash===hash&&receipt.from.toLowerCase()===from.toLowerCase(),action);
      receipts.push({action,hash,block:Number(receipt.blockNumber),from});
      return receipt;
    }
    const deploy=async(name,...args)=>(await send('deploy '+name,artifacts[name]+encode(...args))).contractAddress;
    const registry=await deploy('AgentCapabilityRegistry');
    const grants=await deploy('SessionGrantContract',registry);
    const audit=await deploy('AuditAnchorContract',grants);
    const sessionHash=await digest(session), deadline=Math.floor(Date.parse(deadlineAt)/1000);
    const actors=await Promise.all(['Buyer','Supplier','Carrier'].map(digest));
    const ids=[],tasks=[],policies=[],acceptances=[];
    const active=async i=>(await read(grants,'isGrantActive',ids[i]))[0]===word(1);
    for(const [i,role] of ['quote','shipping'].entries()){
      const cap=await digest(role), providerId=actors[i+1];
      const runtime=await digest('A2A Audit browser'),input=await digest(['part','quantity']);
      const output=await digest(i?['shipping']:['quote','shipping','deliveryReceipt']);
      const scope=await digest([role]);
      ids[i]=await digest([session,'grant',i]);
      tasks[i]=await digest([session,role,order]);
      policies[i]=await digest([cap,input,output,scope,deadline]);
      await send('register '+role,callData('registerCapability',providerId,cap,await digest(accounts[i+1]),await digest([role,providerId]),runtime,input,output,scope,9*32,0),registry);
      await send('grant '+role,callData('issueGrant',ids[i],actors[i],providerId,tasks[i],cap,runtime,input,output,scope,policies[i],1-i,i?ids[0]:0,deadline),grants);
      expect(await active(i),'new permission');
    }
    return {
      async accept(i,terms){
        acceptances[i]=await digest(terms);
        await send('accept '+i,callData('anchorAcceptance',tasks[i],i?tasks[0]:0,ids[i],acceptances[i],policies[i],deadline,accounts[i],accounts[i+1]),audit);
      },
      async outcome(i,hash){
        for(const reporter of [accounts[i+1],accounts[i]]){
          await send('outcome '+i,callData('anchorOutcome',tasks[i],hash,1),audit,reporter);
        }
        const stored=await read(audit,'getTaskCommitment',tasks[i]);
        expect(stored[3]===acceptances[i]&&stored[6]===hash&&stored[7]===word(1)&&stored[5]===word(deadline),'the matching handoff reports');
        const root=await digest([acceptances[i],hash]),anchor=await digest([session,'events',i]);
        await send('audit root '+i,callData('anchorAuditRoot',anchor,ids[i],sessionHash,tasks[i],root),audit);
        expect((await read(audit,'getAnchor',anchor))[4]===root,'audit record');
      },
      async plan(hash){
        const anchor=await digest([session,'plan']);
        const receipt=await send('plan',callData('anchorPlanningRoot',anchor,ids[0],sessionHash,tasks[0],hash),audit);
        const proof=await read(audit,'getAnchor',anchor);
        expect(proof[1]===ids[0]&&proof[2]===sessionHash&&proof[3]===tasks[0]&&proof[4]===hash,'the supplier plan');
        expect((await read(audit,'isPlanningRoot',anchor))[0]===word(1),'the plan marker');
        return {status:'VERIFIED',digest:hash,block:Number(receipt.blockNumber),transactionHash:receipt.transactionHash,contract:audit};
      },
      async revoke(){
        await send('revoke',callData('revokeGrant',ids[0]),grants);
        expect(!(await active(0))&&!(await active(1)),'withdrawal of both permissions');
        expect(receipts.length===17,'the receipt count');
        return receipts;
      }
    };
  }
  return {begin,close};
}
