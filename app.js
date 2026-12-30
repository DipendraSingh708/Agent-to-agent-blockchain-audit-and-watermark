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
  audit:['Order audit','Replay a saved blockchain run or simulate a purchase in your browser.'],
  datasets:['Datasets','Explore recovery rates, delivery times and purchase records.'],
  tests:['Tests','Try a new simulation or check the published results.']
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
  const recorded=s.commitment.status===(browser?'SIGNED':'VERIFIED');
  const revoked=s.afterRevocation==='BLOCK';
  const first=s.actions[0]==='price-items'?'priced the items first, then asked for shipping':'asked for shipping first, then priced the items';
  slides=[
    ['Order','The buyer asks for a price','This package covers '+qty+(qty===1?' order.':' orders.')+' The supplier needs to add up the item prices and shipping before it can send a quote.',[0],[1]],
    ['Plan','The supplier leaves a hidden mark','The supplier '+first+'. The order of those two actions carries a small piece of its identity. This is the watermark.',[2],[3]],
    ['Quote','The price travels back to the buyer','The carrier quoted '+fmt(25*qty)+' for shipping. Including the items, the supplier quoted '+fmt(s.quote)+' in test prices. '+(complete?'Both exchanges have signed receipts.':'Some receipt evidence needs review.'),[4,0],[1,3],true],
    ['Proof',recorded&&revoked?'The record matches and access is closed':'The evidence needs review',
      (browser?'The browser verified the signed plan locally. ':recorded?'The supplier’s plan matches the proof stored on the blockchain. ':'The recorded proof needs review. ')+(revoked?'When the buyer withdrew permission, the app blocked a repeat shipping request.':'The app could not confirm that access was blocked.'),[0,2,4],[]],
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
  set('storyLabel',browser?'Browser simulation · No blockchain':'Saved order · '+names[r.network]);
  set('source',(browser?'24 simulated orders':r.count+' of '+fmt(r.available)+' OCEL packages')+' · Test prices · '+date(r.finishedAt));
  const full=r.sweep[0],complete=s.chainStatus==='CHAIN_COMPLETE';
  const checks=[
    browser?['Signed plan',c.status==='SIGNED','The browser verified the supplier’s signature locally. Plan digest '+c.digest]:['Blockchain record',c.status==='VERIFIED','Plan recorded in block '+c.block+'. Transaction '+c.transactionHash],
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
import {simulate} from './simulation.js';
function deliveries(){
  const hours=+$('hours').value;
  const onTime=data.times.filter(t=>t<=hours*3600).length;
  set('cutoff',hours+(hours===1?' hour':' hours'));
  $('ocel').replaceChildren(line('Packages',fmt(data.times.length)),line('On time',fmt(onTime)),line('Late',fmt(data.times.length-onTime)));
}
function updateDownload(){
  const link=$('download');
  if(link.href.startsWith('blob:'))URL.revokeObjectURL(link.href);
  const report={description:'Recorded blockchain summaries and optional in-browser simulation. Browser runs sign locally and never write to Ethereum.',...data};
  link.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
}
function switchRun(key){
  network.replaceChildren(...Object.keys(data.live).map(k=>new Option(names[k],k)));
  network.value=key;
  selectNetwork();
  updateDownload();
}
function ensure(ok,message){if(!ok)throw Error(message)}
function reviewRuns(){
  let orders=0;
  for(const run of Object.values(data.live)){
    ensure(run.sessions.length===run.count,'Order count mismatch');
    for(const s of run.sessions){
      ensure(s.commitment.status===(run.network==='browser'?'SIGNED':'VERIFIED'),'Unexpected plan status');
      ensure(s.quote===175*s.order.quantity && s.chainStatus==='CHAIN_COMPLETE','Incomplete order');
      ensure(s.afterRevocation==='BLOCK','Revoked access remained open');
      ensure(s.observations.length===2 && s.observations.every(o=>Date.parse(o.storedAt)<=Date.parse(o.deadlineAt)&&o.status==='ON_TIME'),'Storage time mismatch');
      ensure(s.deadlines.length===2 && s.deadlines.every((d,i)=>d.index===i&&d.identified===i),'Missing report attributed to the wrong handoff');
      orders++;
    }
    ensure(run.sweep.length===run.count+1 && run.sweep.every((p,i)=>p.records===run.count-i && (p.id===null || (p.records>=run.minimum && p.id===run.expectedId))),'Recovery sweep mismatch');
  }
  return fmt(orders)+' orders checked. The quotes, permission decisions, timestamps and recovery results are consistent.';
}
function reviewData(){
  const {delivery,times,bpi,external}=data;
  ensure(times.length===delivery.packages && times.filter(t=>t<=48*3600).length===delivery.onTime && delivery.late+delivery.onTime===times.length,'Delivery count mismatch');
  ensure(Object.values(bpi.policyAwareBreakdown).reduce((x,y)=>x+y,0)===bpi.totalItems,'Receipt count mismatch');
  ensure(external.rows.length===96 && external.rows.every(row=>row.verifiedId>=0&&row.verifiedId<=external.trials),'Recovery chart mismatch');
  return fmt(times.length)+' delivery times, '+fmt(bpi.totalItems)+' purchase items and 96 watermark test conditions match the published totals.';
}
const tasks={
  simulate:['Simulate 24 orders','Run three software roles in this tab. They sign receipts, revoke access and try to recover a supplier ID. No transactions are sent.'],
  evidence:['Review order records','Compare prices, receipt times, permission decisions and recovery counts in the loaded summaries.'],
  totals:['Verify dataset totals','Recalculate the 48-hour cutoff and check that the purchase and watermark totals add up.']
};
let running=false;
async function runTask(id){
  if(running||!data)return;
  running=true;
  stopStory();
  document.querySelectorAll('#simulate,#jobs button').forEach(b=>b.disabled=true);
  const job=$('job'),bar=$('progress');
  job.hidden=false;
  job.className='notice running';
  job.querySelector('details').open=false;
  set('jobTitle',tasks[id][0]);set('jobText',tasks[id][1]);
  set('now',id==='simulate'?'Signing and checking each handoff':'Checking the published numbers');
  set('tally','');set('log','');
  bar.hidden=id!=='simulate';bar.value=0;
  scrollTo(0,0);
  let outcome,log='';
  try{
    if(id==='simulate'){
      log='Browser only · ECDSA P-256 signatures · SHA-256 · 16-plan minimum\n';
      const result=await simulate(data.live.ganache.sessions.map(s=>s.order),async n=>{
        set('tally',n+' of 24 checked'); bar.value=n;
        log+='Order '+n+' · two signed handoffs, revoked shipping permission checked\n';
        set('log',log);
        if(n===24)set('now','Checking how many plans can go missing');
        await new Promise(resolve=>setTimeout(resolve,95));
      });
      data.live.browser=result;
      switchRun('browser');
      outcome=(result.recovered?'The plans identified supplier '+result.expectedId+'.':'The plans did not uniquely identify the supplier.')+' Replay a package in Overview or remove plans with the slider. Refreshing clears this simulation.';
      log+=JSON.stringify(result.sweep,null,2);
    }else{
      outcome=id==='evidence'?reviewRuns():reviewData();
      log=id==='evidence'?'Summary consistency only. No new blockchain lookup or re-verification of historical signatures.':JSON.stringify({deliveries:data.delivery,receipts:data.bpi},null,2);
    }
    job.className='notice passed';
    set('now',id==='simulate'?'24 simulated orders completed':'Check passed');
  }catch(e){
    job.className='notice failed';set('now','This check could not finish');
    outcome=e.message;log+=e.message;
  }finally{
    set('jobText',outcome);set('log',log);bar.hidden=true;
    const entry=el('details');
    entry.append(el('summary',tasks[id][0]+' · '+date(new Date())),el('p',outcome),el('pre',log));
    if($('history').firstElementChild?.tagName==='P')$('history').replaceChildren();
    $('history').prepend(entry);
    if($('history').childElementCount>10)$('history').lastElementChild.remove();
    document.querySelectorAll('#simulate,#jobs button').forEach(b=>b.disabled=false);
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
  for(const [id,[title,body]] of Object.entries(tasks)){
    const row=el('div',null,'test'),copy=el('div'),button=el('button',id==='simulate'?'Simulate':'Run check');
    copy.append(el('strong',title),el('p',body));button.onclick=()=>runTask(id);
    row.append(copy,button);$('jobs').append(row);
  }
  $('history').append(el('p','Results from this tab will appear here.'));
  $('simulate').onclick=()=>runTask('simulate');$('simulate').disabled=false;
  set('connection','Browser edition');$('connection').className='online';
}
init().catch(e=>{set('error',e.message);$('error').hidden=false;set('connection','Unable to load')});
