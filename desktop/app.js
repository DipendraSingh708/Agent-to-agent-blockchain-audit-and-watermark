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
async function api(path,post=false){
  const res=await fetch('/api/'+path,post?{method:'POST',headers:{'x-a2a-local':'1'}}:{});
  const body=await res.json();
  if(!res.ok) throw Error(body.error);
  return body;
}
const pages={
  audit:['Order audit','Replay a saved purchase or run a new test with three software agents.'],
  datasets:['Datasets','Explore saved results or run the same checks on the included data.'],
  tests:['Tests','Check the app, its saved evidence and the local blockchain.']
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

let data;
const names={ganache:'Ganache',four:'Besu · 4 validators',single:'Besu · 1 validator'};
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
    obs.receiver+(obs.status==='ON_TIME'?' stored the result on time. The independent record confirms delivery.':' has no confirmed on-time result.'));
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
  const recorded=s.commitment.status==='VERIFIED';
  const revoked=s.afterRevocation==='BLOCK';
  const first=s.actions[0]==='price-items'?'priced the items first, then asked for shipping':'asked for shipping first, then priced the items';
  slides=[
    ['Order','The buyer asks for a price','This package covers '+qty+(qty===1?' order.':' orders.')+' The supplier needs to add up the item prices and shipping before it can send a quote.',[0],[1]],
    ['Plan','The supplier leaves a hidden mark','The supplier '+first+'. The order of those two actions carries a small piece of its identity. This is the watermark.',[2],[3]],
    ['Quote','The price travels back to the buyer','The carrier quoted '+fmt(25*qty)+' for shipping. Including the items, the supplier quoted '+fmt(s.quote)+' in test prices. '+(complete?'Both exchanges have signed receipts.':'Some receipt evidence needs review.'),[4,0],[1,3],true],
    ['Proof',recorded&&revoked?'The record matches and access is closed':'The evidence needs review',
      (recorded?'The supplier’s plan matches the proof stored on the blockchain. ':'The app could not confirm the plan against the blockchain. ')+(revoked?'When the buyer withdrew permission, the app blocked a repeat shipping request.':'The app could not confirm that access was blocked.'),[0,2,4],[]],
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
  set('source',r.count+' of '+fmt(r.available)+' OCEL packages · Test prices · '+date(r.finishedAt));
  const full=r.sweep[0],complete=s.chainStatus==='CHAIN_COMPLETE';
  const checks=[
    ['Blockchain record',c.status==='VERIFIED','Plan recorded in block '+c.block+'. Transaction '+c.transactionHash],
    ['Permission revoked',s.afterRevocation==='BLOCK','After the buyer revoked permission, the shipping request returned '+s.afterRevocation+'.'],
    ['Plan watermark',s.actions.length===2,'The order of the supplier’s actions carries the watermark. '+(s.actions[0]==='price-items'?'Pricing came first.':'Shipping came first.')],
    ['Supplier ID recovery',full.id===r.expectedId,full.id==null?'This run needs at least '+r.minimum+' distinct plans for recovery.':'Recovered ID '+full.id+' from the full run. Expected ID '+r.expectedId+'.'],
    ['Agreed deadlines',complete,'Both sides must sign each handoff deadline. Overall evidence status is '+s.chainStatus+'.'],
    ['Receipt signatures',complete,'The buyer and supplier must sign for the results they receive. Overall evidence status is '+s.chainStatus+'.'],
    ['Missing reports',s.deadlines.length===2&&s.deadlines.every(d=>d.identified===d.index),'The reviewer tried each handoff with both reports hidden. '+s.deadlines.filter(d=>d.identified===d.index).length+' of 2 were identified.'],
    ['Independent timing',s.observations.length===2&&s.observations.every(o=>o.status==='ON_TIME'),s.observations.map(o=>o.receiver+' stored the result at '+o.storedAt.slice(11,23)+' UTC. Deadline '+o.deadlineAt.slice(11,23)+' UTC.').join(' ')]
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
    set('bfcl','BFCL V4 · '+x.eligible+' eligible tasks. Each bar shows how often the correct supplier ID was recovered across '+fmt(x.trials)+' simulations at that level of random loss.');
    for(const row of x.rows.filter(t=>t.size===x.eligible&&t.pattern==='random')){
      const band=el('div',null,'chart'), bar=el('progress');
      bar.max=x.trials;bar.value=row.verifiedId;bar.setAttribute('aria-label',row.loss+'% lost');
      band.append(el('span',row.loss+'% lost'),bar,el('strong',Number((row.verifiedId*100/x.trials).toFixed(1))+'%'));
      $('plot').append(band);
    }
  }else set('bfcl','Replay tasks to generate a recovery chart.');
  $('ocel').replaceChildren(...(d?[line('Packages',fmt(d.packages)),line('On time',fmt(d.onTime)),line('Late',fmt(d.late))]:['Replay deliveries to see results.']));
  $('bpi').replaceChildren(...(b?[line('Items',fmt(b.totalItems)),line('No recorded receipt',fmt(b.naiveMissing)),line('Unresolved after rules',fmt(b.policyAwareBreakdown.UNRESOLVED_MISSING_GR)),el('p','These are review counts. The dataset has no confirmed labels for accuracy.')]:['Run an audit to see results.']));
}
async function refresh(preferred){
  data=await api('features');
  const keys=Object.keys(names).filter(k=>data.live[k]);
  const keep=preferred||network.value;
  network.replaceChildren(...keys.map(k=>new Option(names[k],k)));
  if(keys.includes(keep)) network.value=keep;
  if(keys.length) selectNetwork();
  datasets();
}
async function benchmark(){
  const {methods}=await api('benchmark');
  const labels={local:'Local logs',receipts:'Signed receipts',full:'Full audit'};
  $('metrics').replaceChildren(...methods.map(m=>line(labels[m.id],(m.accuracy*100).toFixed(2)+'% accuracy · '+m.auc.toFixed(3)+' AUC')));
}

const tasks={
  'features-live':['Ganache order audit','Run both handoffs for 24 packages on a local test blockchain.'],
  besu:['Besu order audit','Run one package and verify its transactions on one local validator. A single plan is too short for ID recovery.'],
  'features-check':['Saved evidence','Recheck journals, signatures and receiver records for all saved networks.'],
  regression:['Project tests','Check that earlier features still work after recent changes.'],
  verify:['Earlier benchmarks','Verify the saved delivery and purchase cases against expected decisions.'],
  dashboard:['Dashboard checks','Test complete, one-sided and missing reports and validate dataset totals.'],
  bpi:['BPI purchase audit','Apply goods receipt rules.'],
  deadlines:['Delivery replay','Check the 48-hour deadline.'],
  'features-external':['Berkeley task replay','Simulate random plan loss.']
};
for(const id of ['features-live','besu','features-check','regression','verify','dashboard']){
  const row=el('div',null,'test'),body=el('div'),btn=el('button','Run test');
  body.append(el('strong',tasks[id][0]),el('p',tasks[id][1]));
  btn.dataset.run=id;row.append(body,btn);$('jobs').append(row);
}
function fail(error){
  set('error',error.message==='Failed to fetch'?'Cannot reach the local app. Open A2A-Audit.exe and refresh this page.':error.message);
  $('error').hidden=false;
}
function busy(active){document.querySelectorAll('[data-run]').forEach(btn=>btn.disabled=active)}
let shown, pending=false, timer, loaded=false;
function explain(run){
  const output=run.output;
  const last=pattern=>[...output.matchAll(pattern)].at(-1);
  const live=run.id==='features-live', besu=run.id==='besu';
  const info={steps:['Prepare','Check','Results'],index:1};
  const count=(n,max,what)=>{
    info.value=+n;info.max=+max;
    info.tally=fmt(+n)+' of '+fmt(+max)+' '+what;
  };
  if(live||besu){
    const step=last(/Audit step (\d+) (\d+) (\w+)/g);
    const verified=last(/Verified (\d+) of (\d+)/g);
    const done=Number(verified?.[1]||0), total=live?24:1;
    info.steps=['Set up','Exchange','Check','Results'];
    count(done,total,live?'orders checked':'order checked');
    info.index=0;
    info.title=besu?'Starting the local blockchain':'Preparing the next order';
    info.text=besu?'The local validator needs to start producing blocks before it can record this order.':'Three test agents will request a price, arrange shipping and sign receipts for each order.';
    if(step&&done<total){
      const stage=step[3], n=step[1];
      const prefix=live?'Order '+n+' · ':'';
      if(stage==='setup'){
        info.title=prefix+'Setting up permissions';
        info.text='The app is preparing a private test order and the rules for who may act on it.';
      }
      if(stage==='request'){
        info.index=1;
        info.title=prefix+'The agents are working out a price';
        info.text='The buyer asks for a quote. The supplier gets a shipping price from the carrier and sends the total back.';
      }
      if(stage==='review'){
        info.index=2;
        info.title=prefix+'Checking the signed records';
        info.text='The app checks each receipt, compares the supplier’s plan with the blockchain and makes sure withdrawn permission blocks another request.';
      }
    }
    if(done===total){
      info.index=3;
      info.title=live?'Looking for the supplier’s hidden mark':'Confirming the blockchain record';
      info.text=live?'The app combines clues from the plans, then removes plans to see when it can no longer identify the supplier.':'The app is checking the transaction receipts against the local validator’s copy.';
    }
    const result=data?.live[besu?'single':'ganache'];
    info.successTitle=live?'Both handoffs verified for all 24 orders':'Both handoffs were verified';
    info.success=besu?'The validator confirmed the order. This run has one plan. Identifying the supplier requires at least '+(result?.minimum||16)+'.':
      'The buyer, supplier and carrier completed both handoffs for every order. '+(result?.recovered?'The combined plans revealed supplier ID '+result.expectedId+'. ':'')+'Open Overview to replay an order.';
  }else if(run.id==='features-external'){
    const trial=last(/Paired trials completed (\d+) \/ (\d+)/g);
    if(trial)count(trial[1],trial[2],'trials');
    info.title='How much of the plan can go missing?';
    info.text='The app hides parts of sample plans and tries to identify the supplier from what remains. Each trial tests several patterns of missing data.';
    info.successTitle='The recovery chart is ready';
    info.success='Open Datasets to see how often the supplier was identified at each level of missing information.';
  }else if(run.id==='deadlines'){
    const deliveries=last(/Deliveries checked (\d+) of (\d+)/g);
    if(deliveries)count(deliveries[1],deliveries[2],'deliveries');
    info.title='Checking the 48-hour delivery deadline';
    info.text='The app compares dispatch and delivery times, then hides both reports to see whether the independent record gives the same answer.';
    const d=data?.delivery;
    info.successTitle='Delivery times checked';
    info.success=d?fmt(d.onTime)+' packages arrived on time and '+fmt(d.late)+' were late. The test checks whether the app can tell the difference.':'Open Datasets for delivery times.';
  }else if(run.id==='bpi'){
    const purchases=last(/Purchases checked (\d+)/g);
    if(purchases)info.tally=fmt(+purchases[1])+' items reviewed';
    info.title='Finding purchases that still need a receipt';
    info.text='The app checks for deleted items and exceptions before flagging a missing receipt for review.';
    info.successTitle='Purchase review finished';
    const b=data?.bpi;
    info.success=b?fmt(b.policyAwareBreakdown.UNRESOLVED_MISSING_GR)+' of '+fmt(b.totalItems)+' items still need a receipt check. A missing record alone does not prove a delivery failed.':'Open Datasets for the purchase review.';
  }else if(run.id==='regression'){
    const n=output.match(/^✔ /gm)?.length;
    if(n)info.tally=n+' checks passed so far';
    info.title='Making sure earlier features still work';
    info.text='The app tries known examples, including missing receipts and expired permissions, and compares its decisions with the expected answers.';
    info.successTitle='Project tests passed';
    const tests=output.match(/pass (\d+)/);
    info.success=tests?tests[1]+' checks passed. Open Technical details to inspect individual tests.':'The checks finished successfully.';
  }else if(run.id==='features-check'){
    const a=last(/Archives checked (\d+) of (\d+)/g);
    if(a)count(a[1],a[2],'saved runs');
    info.title='Checking saved evidence';
    info.text='The app reopens saved orders and checks signatures, receipt times and proof of each plan. It uses saved records without starting a new blockchain.';
    info.successTitle='The saved records agree';
    info.success='The most recent complete run from each saved network passed the evidence checks.';
  }else if(run.id==='dashboard'){
    info.title='Testing what happens when reports go missing';
    info.text='The app checks a complete order, an order with one report and one with both reports missing.';
    info.successTitle='All three examples gave the expected answer';
    info.success='The app confirmed the complete record, recovered the one-sided record and identified the handoff with no reports. Dataset totals also matched.';
  }else{
    info.title='Comparing past decisions with expected answers';
    info.text='The app reviews sample deliveries and purchases with known outcomes, including examples with missing or conflicting reports.';
    info.successTitle='The earlier results still match';
    info.success='The app identified the expected problems in the saved examples. View the accuracy and ROC chart in Datasets.';
  }
  return info;
}
function display(run){
  const box=$('job'), running=run.status==='running', passed=run.status==='passed', info=explain(run);
  box.hidden=false;
  box.className='notice '+run.status;
  set('jobTitle',(running?'Live · ':passed?'Passed · ':'Needs review · ')+tasks[run.id][0]);
  set('tally',running?info.tally||'Working…':'');
  const stages=$('runSteps');
  stages.hidden=!running;
  if(running)stages.replaceChildren(...info.steps.map((name,i)=>el('span',name,i===info.index?'here':i<info.index?'past':'')));
  const bar=$('progress');
  bar.hidden=!running||!info.max;
  if(info.max){bar.max=info.max;bar.value=info.value;}
  const busyPort=run.output.includes('is in use');
  const failure=busyPort?'Another app is using a blockchain port. Close the other local blockchain and try again.':'The check stopped before it could confirm the result. Your last saved order is still shown. Open Technical details for the reason.';
  const title=running?info.title:passed?info.successTitle:'This check could not finish';
  const message=running?info.text:passed?info.success:failure;
  if($('now').textContent!==title)set('now',title);
  if($('jobText').textContent!==message)set('jobText',message);
  if($('log').textContent!==run.output)set('log',run.output);
}
async function poll(){
  clearTimeout(timer);
  if(pending)return;
  pending=true;
  let active;
  try{
    const state=await api('status');active=state.active;
    set('connection','Local server online');$('connection').className='online';
    $('error').hidden=true;
    const current=state.history[0];
    if(!loaded || current?.startedAt!==shown){
      if(!loaded || (current?.status==='passed'&&['features-live','besu','bpi','deadlines','features-external'].includes(current.id))){
        await refresh(!loaded?undefined:current.id==='besu'?'single':current.id==='features-live'?'ganache':undefined);
      }
      if(!loaded) await benchmark();
      $('history').replaceChildren(...state.history.map(r=>{
        const item=el('details'),head=el('summary',(tasks[r.id]?.[0]||r.id)+' · '+r.status+' · '+date(r.finishedAt));
        item.append(head,el('pre',r.output));return item;
      }));
      if(!current)set('history','Test results will appear here during this session.');
      if(current&&!active)display(current);
      shown=current?.startedAt;loaded=true;
    }
    if(active)display(active);
    busy(!!active);
  }catch(e){set('connection','Check connection');$('connection').className='';fail(e)}
  finally{pending=false;timer=setTimeout(poll,active?1200:4500)}
}
for(const button of document.querySelectorAll('[data-run]'))button.onclick=async()=>{
  stopStory();busy(true);
  try{
    const run=await api('run/'+button.dataset.run,true);
    display(run);$('job').querySelector('details').open=false;scrollTo(0,0);
    await poll();
  }catch(e){busy(false);fail(e)}
};
navigate();
poll();
