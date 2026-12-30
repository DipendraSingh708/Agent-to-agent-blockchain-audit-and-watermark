const $ = id => document.getElementById(id);
const set = (id,value) => $(id).textContent=value;
function setupTheme(){
  const key='a2a-theme', button=$('themeToggle');
  const system=window.matchMedia('(prefers-color-scheme: dark)');
  const chart=document.querySelector('a[href$="roc.svg"]');
  const valid=value=>value==='dark'||value==='light';
  let preference;
  try{preference=localStorage.getItem(key)}catch{/* Storage may be disabled. */}
  function apply(){
    const theme=valid(preference)?preference:system.matches?'dark':'light';
    const dark=theme==='dark';
    document.documentElement.dataset.theme=theme;
    button.title='Switch to '+(dark?'light':'dark')+' mode';
    button.setAttribute('aria-label',button.title);
    button.querySelector('span').textContent=dark?'Light':'Dark';
    if(chart)chart.hash=dark?'dark':'';
  }
  button.addEventListener('click',()=>{
    preference=document.documentElement.dataset.theme==='dark'?'light':'dark';
    apply();
    try{localStorage.setItem(key,preference)}catch{/* Keep this tab's choice. */}
  });
  system.addEventListener('change',()=>{if(!valid(preference))apply()});
  window.addEventListener('storage',event=>{
    if(event.key===key||event.key===null){preference=event.newValue;apply()}
  });
  apply();
}
setupTheme();
const fmt = n=>n.toLocaleString('en-US');
const date = t=>new Date(t).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
function el(tag,value,cls){
  const e=document.createElement(tag);
  if(value!=null)e.textContent=value;
  if(cls)e.className=cls;
  return e;
}
const pages={
  audit:['Order audit','Replay a saved purchase or run a new test with three software agents.'],
  datasets:['Datasets','Explore saved results or run the same checks on the included data.'],
  tests:['Tests','Check the app, its saved evidence and the local test blockchain.']
};
function navigate(){
  if(location.hash==='#datasets'||location.hash==='#tests')stopStory();
  const key=Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):'audit';
  for(const k of Object.keys(pages)) $(k).hidden=k!==key;
  for(const link of document.querySelectorAll('nav a')){
    link.classList.toggle('selected',link.hash==='#'+key);
    if(link.hash==='#'+key)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
  }
  set('title',pages[key][0]);set('subtitle',pages[key][1]);
  document.querySelector('.primary').hidden=key!=='audit';
  scrollTo(0,0);
}
onhashchange=navigate;
for(const link of document.querySelectorAll('nav a')){
  link.addEventListener('click',event=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    history.pushState(null,'',link.hash);
    navigate();
  });
}

let data;
const names={ganache:'Ganache',four:'Besu · 4 validators',single:'Besu · 1 validator',browser:'Browser simulation'};
const network=$('network'),pkg=$('package'),loss=$('loss'),hop=$('hop');
function result(id,ok,headline,message){
  $(id).classList.toggle('warn',!ok);
  $(id).replaceChildren(el('b',headline),el('span',message));
}
function recovery(){
  const r=data.live[network.value], point=r.sweep[+loss.value];
  set('removed',loss.value+' of '+r.count);
  const plans=$('plans');
  if(plans.childElementCount!==r.count)
    plans.replaceChildren(...r.sessions.map(()=>el('i')));
  [...plans.children].forEach((item,i)=>item.classList.toggle('removed',i<+loss.value));
  set('planKey',point.records+' of '+r.count+' plans left · At least '+r.minimum+' needed');
  const ok=point.id===r.expectedId;
  result('outcome',ok,ok?'Supplier ID '+point.id+' recovered':point.records<r.minimum?'Too few plans':point.id==null?'No unique match':'Unexpected ID',
    point.records<r.minimum?(r.count<r.minimum?'Choose a larger saved run to try recovery.':'Move the slider left to bring back at least '+(r.minimum-point.records)+' more '+(r.minimum-point.records===1?'plan.':'plans.')):ok?'The remaining clues still point to the original supplier.':'The remaining clues do not confirm a single supplier.');
}
function receipt(){
  const s=data.live[network.value].sessions[+pkg.value], i=+hop.value;
  const obs=s.observations[i], d=s.deadlines[i];
  const ok=d.identified===d.index;
  result('receipt',ok&&obs.status==='ON_TIME',ok?'Missing reports detected':'Handoff needs review',
    obs.receiver+(obs.status==='ON_TIME'?' stored the result on time. '+(network.value==='browser'?'The browser recorded the storage time.':'The independent record confirms delivery.'):' has no confirmed on-time result.'));
}
let stepIndex=0, slides=[], playback=null;
function stopStory(){
  clearTimeout(playback);
  playback=null;
  if(slides.length)set('play',stepIndex===slides.length-1?'Replay walkthrough':stepIndex?'Resume walkthrough':'Play walkthrough');
}
function renderStory(index){
  $('scene').classList.remove('paused');
  stepIndex=index;
  const [,title,description,focus,path,reverse]=slides[index];
  set('stepCount','Step '+(index+1)+' of '+slides.length);
  set('storyTitle',title);
  set('storyText',description);
  $('scene').classList.toggle('reverse',!!reverse);
  const routes=$('scene').querySelectorAll('.route span');
  routes[0].textContent=reverse?'Total quote':'Purchase request';
  routes[1].textContent=reverse?'Shipping price':'Shipping request';
  [...$('scene').children].forEach((node,i)=>{
    node.classList.toggle('spot',focus.includes(i));
    node.classList.toggle('trail',path.includes(i));
    if(path.includes(i))node.querySelector('i').replaceWith(el('i'));
  });
  [...$('stepList').children].forEach((btn,i)=>{
    btn.classList.toggle('past',i<index);
    if(i===index)btn.setAttribute('aria-current','step');
    else btn.removeAttribute('aria-current');
  });
  $('prev').disabled=!index;
  $('next').disabled=index===slides.length-1;
  if(!playback || $('next').disabled)stopStory();
  else {
    set('play','Pause walkthrough');
    playback=setTimeout(()=>renderStory(index+1),Math.max(6000,description.split(/\s+/).length*330));
  }
}
function jump(index){stopStory();renderStory(index)}
function prepareStory(r,s){
  stopStory();
  const qty=s.order.quantity;
  const id=r.sweep[0].id;
  const complete=s.chainStatus==='CHAIN_COMPLETE';
  const browser=r.network==='browser';
  const recorded=s.commitment.status===(browser&&r.engine!=='Ganache'?'SIGNED':'VERIFIED');
  const revoked=s.afterRevocation==='BLOCK';
  const first=s.actions[0]==='price-items'?'priced the items first, then asked for shipping':'asked for shipping first, then priced the items';
  slides=[
    ['Order','The buyer asks for a price','This package covers '+qty+(qty===1?' order.':' orders.')+' The supplier needs to add up the item prices and shipping before it can send a quote.',[0],[1]],
    ['Plan','The supplier leaves a hidden mark','The supplier '+first+'. The order of those two actions carries a small piece of its identity. This is the watermark.',[2],[3]],
    ['Quote','The price travels back to the buyer','The carrier quoted '+fmt(25*qty)+' for shipping. Including the items, the supplier quoted '+fmt(s.quote)+' in test prices. '+(complete?'Both exchanges have signed receipts.':'Some receipt evidence needs review.'),[4,0],[1,3],true],
    ['Proof',recorded&&revoked?'The record matches and access is closed':'The evidence needs review',
      (browser&&r.engine!=='Ganache'?'The browser verified the signed plan locally. ':recorded?'The supplier’s plan matches the proof stored on the blockchain. ':'The recorded proof needs review. ')+(revoked?'When the buyer withdrew permission, the app blocked a repeat shipping request.':'The app could not confirm that access was blocked.'),[0,2,4],[]],
    ['Identity',id!==null&&id===r.expectedId?'Supplier ID '+id+' recovered':r.count<r.minimum?'More plans are needed':'No confirmed match',
      (id!==null&&id===r.expectedId?'The app combined clues from all '+r.count+' plans in this run and found the original supplier.':r.count<r.minimum?'This run has '+r.count+(r.count===1?' plan.':' plans.')+' The app needs at least '+r.minimum+' to identify the supplier.':'The available clues did not identify the expected supplier.')+
      (r.count>=r.minimum?' Try removing plans with the Watermark recovery slider below.':' Choose the Ganache run to see a larger example.'),[2],[]]
  ];
  $('stepList').replaceChildren(...slides.map(([label],i)=>{
    const b=el('button',label);b.onclick=()=>jump(i);return b;
  }));
  $('story').hidden=false;
  renderStory(0);
}
$('play').onclick=()=>{
  if(playback){stopStory();$('scene').classList.add('paused');return;}
  playback=true;
  renderStory(stepIndex===slides.length-1?0:stepIndex);
};
$('prev').onclick=()=>jump(stepIndex-1);
$('next').onclick=()=>jump(stepIndex+1);
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopStory()});
function showPackage(){
  const r=data.live[network.value], s=r.sessions[+pkg.value], c=s.commitment;
  set('quantity',s.order.quantity+(s.order.quantity===1?' order':' orders'));
  set('price','Quote · '+fmt(s.quote));
  set('shipping','Shipping · '+fmt(25*s.order.quantity));
  const browser=r.network==='browser';
  set('storyLabel',browser?names.browser+' · '+(r.engine==='Ganache'?'Verified on a temporary test chain':'No blockchain'):'Saved order · '+names[r.network]);
  set('source',(browser?'24 orders in this tab':r.count+' of '+fmt(r.available)+' OCEL packages')+' · Test prices · '+date(r.finishedAt));
  const full=r.sweep[0],complete=s.chainStatus==='CHAIN_COMPLETE';
  const checks=[
    browser&&r.engine!=='Ganache'?['Signed plan',c.status==='SIGNED','The browser verified the supplier’s signature locally. Plan digest '+c.digest]:['Blockchain record',c.status==='VERIFIED','Plan recorded in block '+c.block+'. Transaction '+c.transactionHash],
    ['Permission revoked',s.afterRevocation==='BLOCK','After the buyer revoked permission, the shipping request returned '+s.afterRevocation+'.'],
    ['Plan watermark',s.actions.length===2,'The order of the supplier’s actions carries the watermark. '+(s.actions[0]==='price-items'?'Pricing came first.':'Shipping came first.')],
    ['Supplier ID recovery',full.id===r.expectedId,full.id==null?'This run needs at least '+r.minimum+' distinct plans for recovery.':'Recovered ID '+full.id+' from the full run. Expected ID '+r.expectedId+'.'],
    ['Agreed deadlines',complete,'Both sides must sign each handoff deadline. Overall evidence status is '+s.chainStatus+'.'],
    ['Receipt signatures',complete,'The buyer and supplier must sign for the results they receive. Overall evidence status is '+s.chainStatus+'.'],
    ['Missing reports',s.deadlines.length===2&&s.deadlines.every(d=>d.identified===d.index),'The reviewer tried each handoff with both reports hidden. '+s.deadlines.filter(d=>d.identified===d.index).length+' of 2 were identified.'],
    [browser?'Browser receipt timing':'Independent timing',s.observations.length===2&&s.observations.every(o=>o.status==='ON_TIME'),s.observations.map(o=>o.receiver+' stored the result at '+o.storedAt.slice(11,23)+' UTC. Deadline '+o.deadlineAt.slice(11,23)+' UTC.').join(' ')]
  ];
  const count=checks.filter(row=>row[1]).length;
  set('score',count===7&&r.count<r.minimum?'7 passed · 1 needs data':count+' of '+checks.length+' passed');
  $('score').classList.toggle('warn',count!==checks.length);
  $('checks').replaceChildren(...checks.map(([label,ok,evidence])=>{
    const item=el('details'), head=el('summary');
    const mark=el('span',ok?'✓':'!',ok?'pass':'warn');
    mark.setAttribute('aria-label',ok?'Passed':'Review');
    head.append(mark,label);item.append(head,el('p',evidence));return item;
  }));
  prepareStory(r,s);
  receipt();recovery();
}
function selectNetwork(){
  const r=data.live[network.value];
  pkg.replaceChildren(...r.sessions.map((s,i)=>new Option(s.order.part,i)));
  loss.max=r.count;loss.value=0;showPackage();
}
network.onchange=selectNetwork;pkg.onchange=showPackage;hop.onchange=receipt;loss.oninput=recovery;
function line(label,value){
  const row=el('div',null,'metric');row.append(el('strong',label),el('span',value));return row;
}
function datasets(){
  const {external:x,delivery:d,bpi:b}=data;
  $('plot').replaceChildren();
  if(x){
    set('bfcl','BFCL V4 · '+x.eligible+' eligible tasks. Each bar shows how often the original supplier ID was recovered across '+fmt(x.trials)+' recorded trials at that level of loss.');
    for(const row of x.rows.filter(t=>t.size===+$('size').value&&t.pattern===$('pattern').value)){
      const band=el('div',null,'chart'), bar=el('progress');
      bar.max=x.trials;bar.value=row.verifiedId;bar.setAttribute('aria-label',row.loss+'% lost');
      band.append(el('span',row.loss+'% lost'),bar,el('strong',Number((row.verifiedId*100/x.trials).toFixed(1))+'%'));
      $('plot').append(band);
    }
  }else set('bfcl','Replay tasks to generate a recovery chart.');
  deliveries();
  $('bpi').replaceChildren(...(b?[line('Items',fmt(b.totalItems)),line('No recorded receipt',fmt(b.naiveMissing)),line('Unresolved after rules',fmt(b.policyAwareBreakdown.UNRESOLVED_MISSING_GR)),el('p','These are review counts. The dataset has no confirmed labels for accuracy.')]:['Run an audit to see results.']));
}
import {simulate} from './simulation.js?v=1.3';
function deliveries(){
  const hours=+$('hours').value;
  const onTime=data.times.filter(t=>t<=hours*3600).length;
  set('cutoff',hours+(hours===1?' hour':' hours'));
  $('ocel').replaceChildren(line('Packages',fmt(data.times.length)),line('On time',fmt(onTime)),line('Late',fmt(data.times.length-onTime)));
}
function updateDownload(){
  const link=$('download');
  if(link.href.startsWith('blob:'))URL.revokeObjectURL(link.href);
  const report={description:'Recorded desktop runs and optional in-browser results. Ganache transactions use a temporary test network. Signed simulations use no blockchain.',...data};
  link.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
}
function switchRun(key){
  network.replaceChildren(...Object.keys(data.live).map(k=>new Option(names[k],k)));
  network.value=key;
  selectNetwork();
  updateDownload();
}
function ensure(ok,message){if(!ok)throw Error(message)}

import {openChain} from './ganache.js';
import {runCheck} from './checks.js';
import {replayDataset} from './dataset-jobs.js';

const tasks={
  'features-live':['Ganache order audit','Run both handoffs for 24 packages on a temporary Ethereum test chain in this tab.'],
  besu:['Besu order audit · replay','Check the 17 recorded transactions for one order. This replays an earlier validator run.'],
  'features-check':['Saved evidence','Compare recorded prices, plan references, permissions and receipt times across runs.'],
  regression:['Project tests','Exercise signing, permissions and recovery in this browser. The 61 Node.js tests run separately on desktop.'],
  verify:['Earlier benchmarks','Verify the saved delivery and purchase decisions against expected outcomes.'],
  dashboard:['Dashboard checks','Test complete, one-sided and missing reports and validate dataset totals.'],
  bpi:['BPI purchase audit','Apply goods receipt rules to anonymized groups of purchases.'],
  deadlines:['Delivery replay','Check 1,128 delivery times against a 48-hour deadline.'],
  'features-external':['Berkeley task replay','Recalculate supplier identification at different levels of missing information.'],
  simulate:['Signed simulation','Run 24 orders without starting a blockchain.']
};
const datasetsToRun=['features-external','deadlines','bpi'];
const orderSteps=['Set up','Exchange','Check','Results'];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let running=false;
function progress(steps,index,title,text,done,total,unit){
  set('now',title);set('jobText',text);
  set('tally',fmt(done)+' of '+fmt(total)+' '+unit);
  $('progress').max=total;$('progress').value=done;
  $('runSteps').replaceChildren(...steps.map((name,i)=>el('span',name,i===index?'here':i<index?'past':'')));
}
function appendLog(line){
  const output=$('log');
  output.append(document.createTextNode(line+'\n'));
}
async function runOrders(onChain){
  const orders=data.live.ganache.sessions.map(s=>s.order);
  const chain=onChain?await openChain():null;
  const phases={
    setup:[0,'Setting up permissions',onChain?'The test chain registers the supplier and carrier and grants permission to handle this order.':'The app assigns permission for this purchase and its shipping request.'],
    request:[1,'The agents are working out a price','The buyer asks for a quote. The supplier gets a shipping price from the carrier and sends the total back.'],
    review:[2,'Checking the signed records',onChain?'The app verifies the receipts, checks the plan against the blockchain and withdraws shipping permission.':'The app compares the receipts and checks that a repeat request is blocked after permission is withdrawn.']
  };
  async function stage(n,key,order){
    const [i,label,detail]=phases[key];
    progress(orderSteps,i,'Order '+n+' · '+label,detail,n-1,24,'orders checked');
    appendLog('Audit step '+n+' 24 '+key+' · '+order.part);
    // Let the browser paint even when the local computation is very fast.
    await pause(onChain?95:135);
  }
  let txs=0;
  try{
    appendLog(onChain?'Ganache 7.9.2 · isolated in-memory network 1337 · no wallet connection':'Web Crypto · ECDSA P-256 · no blockchain');
    const result=await simulate(orders,(n,s)=>{
      if(onChain){
        ensure(s.transactions?.length===17&&s.commitment.status==='VERIFIED','Missing contract evidence.');
        txs+=s.transactions.length;
        appendLog('17 receipts · planning block '+s.commitment.block+' · '+s.commitment.transactionHash);
      }
      appendLog('Verified '+n+' of 24 '+s.order.part+' on both hops · after revocation '+s.afterRevocation);
      $('progress').value=n;
    },chain,async(n,phase,order)=>stage(n,phase,order));
    progress(orderSteps,3,'Looking for the supplier’s hidden mark','The app combines clues from the plans and checks how much evidence can go missing.',24,24,'orders checked');
    appendLog(JSON.stringify(result.sweep,null,2));
    await pause(600);
    data.live.browser=result;
    names.browser=onChain?'Ganache · this tab':'Signed simulation';
    switchRun('browser');
    const identity=result.recovered?'Supplier ID '+result.expectedId+' recovered.':'The available clues did not identify a unique supplier.';
    return {title:'Both handoffs verified for all 24 orders',
      text:(onChain?txs+' Ganache transactions confirmed. ':'Signed in this browser without a blockchain. ')+identity+' Replay the order in Overview or download the results before refreshing.',
      log:identity+' '+(onChain?txs+' transaction receipts verified.':'')};
  }finally{if(chain)await chain.close()}
}
async function replayBesu(){
  const response=await fetch('./besu-replay.json');
  ensure(response.ok,'The saved Besu transactions are unavailable.');
  const rows=await response.json(),run=data.live.single,record=run.sessions[0];
  const expected=['deploy registry','deploy grantContract','deploy auditContract','register quote','grant quote','register ship','grant ship','accept 0','accept 1','outcome 1','acknowledge 1','audit root 1','planning root 0','outcome 0','acknowledge 0','audit root 0','revoke'];
  ensure(rows.length===17&&new Set(rows.map(row=>row.hash)).size===17,'Missing or repeated Besu transaction.');
  const labels=['Checking the recorded permissions','Following the two handoffs','Matching the plan and revocation','Reading the saved result'];
  for(const [i,row] of rows.entries()){
    const index=i<7?0:i<12?1:i<16?2:3;
    progress(orderSteps,index,labels[index],'Replaying a saved one-validator Besu run. No new validator is running in your browser.',i+1,17,'transactions');
    ensure(row.action===expected[i]&&/^0x[0-9a-f]{64}$/i.test(row.hash)&&Number.isInteger(row.block)&&(!i||row.block>rows[i-1].block),'A recorded Besu transaction is inconsistent.');
    appendLog(row.action+' · block '+row.block+' · '+row.hash);
    await pause(160);
  }
  ensure(record.commitment.transactionHash===rows[12].hash&&record.commitment.block===rows[12].block&&record.chainStatus==='CHAIN_COMPLETE'&&record.afterRevocation==='BLOCK','The Besu plan does not match the saved order.');
  switchRun('single');
  return {title:'The 17 saved Besu transactions match the order',text:'The original run covered one package. At least 16 plans are needed for supplier identification.',log:'Offline replay of the desktop run from '+run.finishedAt+'. No live Besu RPC request.'};
}
async function runTask(id){
  if(running||!data)return;
  running=true;
  stopStory();
  const buttons=document.querySelectorAll('[data-run]');
  buttons.forEach(btn=>btn.disabled=true);
  const job=$('job'),bar=$('progress'),stages=$('runSteps');
  const order=id==='features-live'||id==='simulate';
  const replay=id==='besu',dataset=datasetsToRun.includes(id);
  job.hidden=false;job.className='notice running';job.querySelector('details').open=false;
  set('jobTitle',(replay?'Replay · ':'Live · ')+tasks[id][0]);
  set('log','');$('retrySigned').hidden=true;
  bar.hidden=stages.hidden=false;
  const steps=order||replay?orderSteps:['Prepare','Check','Results'];
  const start=id==='features-live'?'Starting the local blockchain':replay?'Opening the saved Besu run':'Preparing the test';
  progress(steps,0,start,tasks[id][1],0,1,'');
  set('tally','Preparing…');scrollTo(0,0);
  let passed=false;
  try{
    await pause(350);
    const report=(done,total,text)=>{
      const label={'features-external':'trials',deadlines:'deliveries',bpi:'items','features-check':'saved runs'}[id]||'checks';
      progress(steps,1,tasks[id][0],text,done,total,label);
      appendLog(fmt(done)+' / '+fmt(total)+' '+label+' · '+text);
      return pause(total>10?120:240);
    };
    const result=order?await runOrders(id==='features-live'):replay?await replayBesu():
      dataset?await replayDataset(id,data,report):await runCheck(id,data,report);
    if(result.updates){
      Object.assign(data,result.updates);
      if(id==='deadlines')$('hours').value=48;
      datasets();updateDownload();
    }
    if(!order&&!replay){
      progress(steps,2,result.title,result.text,1,1,'');
      set('tally','Complete');await pause(400);
    }
    set('now',result.title);set('jobText',result.text);appendLog(result.log);passed=true;
  }catch(e){
    set('now','This check could not finish');
    set('jobText',id==='features-live'?'Ganache did not complete the audit. Retry or run a signed simulation without the blockchain.':e.message);
    $('retrySigned').hidden=id!=='features-live';
    appendLog(e.message);
  }finally{
    set('jobTitle',(passed?'Passed · ':'Needs review · ')+tasks[id][0]);set('tally','');
    bar.hidden=stages.hidden=true;
    job.className='notice '+(passed?'passed':'failed');
    const entry=el('details');
    entry.append(el('summary',$('jobTitle').textContent+' · '+date(new Date())),el('p',$('jobText').textContent),el('pre',$('log').textContent));
    if($('history').firstElementChild?.tagName==='P')$('history').replaceChildren();
    $('history').prepend(entry);
    if($('history').childElementCount>12)$('history').lastElementChild.remove();
    buttons.forEach(b=>b.disabled=false);
    running=false;
  }
}
async function init(){
  navigate();
  const response=await fetch('./evidence.json');
  ensure(response.ok,'The published data could not be loaded. Refresh to retry.');
  data=await response.json();
  switchRun('ganache');
  $('size').onchange=$('pattern').onchange=datasets;
  $('hours').oninput=deliveries;
  $('reset').onclick=()=>{$('hours').value=48;deliveries()};
  datasets();
  const labels={local:'Local logs',receipts:'Signed receipts',full:'Full audit'};
  $('metrics').replaceChildren(...data.methods.map(m=>line(labels[m.id],(m.accuracy*100).toFixed(2)+'% accuracy · '+m.auc.toFixed(3)+' AUC')));
  const reasons={GR_RECORDED:'Receipt recorded',UNRESOLVED_MISSING_GR:'Unresolved',ITEM_DELETED:'Deleted',REVIEW_RECEIPT_REVERSAL:'Reversal to review',POLICY_WAIVED_GR:'Receipt waived'};
  $('breakdown').replaceChildren(...Object.entries(data.bpi.policyAwareBreakdown).map(([key,value])=>line(reasons[key],fmt(value))));
  for(const id of ['features-live','besu','features-check','regression','verify','dashboard']){
    const [title,body]=tasks[id];
    const row=el('div',null,'test'),copy=el('div'),button=el('button',id==='besu'?'Replay':'Run test');
    copy.append(el('strong',title),el('p',body));button.dataset.run=id;
    row.append(copy,button);$('jobs').append(row);
  }
  $('history').append(el('p','Test results will appear here during this session.'));
  for(const btn of document.querySelectorAll('[data-run]')){
    btn.disabled=false;
    btn.onclick=()=>runTask(btn.dataset.run);
  }
  set('connection','Browser edition');$('connection').className='online';
}
init().catch(e=>{set('error',e.message);$('error').hidden=false;set('connection','Unable to load')});
