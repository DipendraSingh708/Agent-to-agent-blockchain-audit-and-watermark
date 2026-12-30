// Browser calculations use the desktop experiment's anonymized inputs.
// Only public BFCL task IDs and counts of BPI flag combinations are needed.
const fmt = value => value.toLocaleString('en-US');
const encoder = new TextEncoder();

function check(ok, message) {
  if (!ok) throw Error(message);
}

async function deliveryReplay({times,delivery:reference}, progress) {
  const total = times.length;
  check(total === reference.packages && total > 0, 'Delivery data is incomplete.');
  let onTime = 0;
  for (let i = 0; i < total; i++) {
    const seconds = times[i];
    check(Number.isFinite(seconds) && seconds >= 0, 'Invalid delivery duration.');
    if (seconds <= 48 * 3600) onTime++;
    if ((i+1)%100 === 0 || i+1 === total)
      await progress(i+1,total,'Checking each package against the 48-hour delivery deadline.');
  }
  const late = total - onTime;
  check(onTime === reference.onTime && late === reference.late, 'Delivery totals differ from the desktop replay.');
  return {
    title:'Delivery times checked',
    text:fmt(onTime)+' packages arrived within 48 hours and '+fmt(late)+' arrived late.',
    log:'Recalculated from '+fmt(total)+' elapsed times. Arrivals exactly at the cutoff count as on time.\n'+
      'The desktop checks for hidden reports and missing storage records remain recorded results.',
    updates:{delivery:{...reference,onTime,late}}
  };
}

// The desktop evaluator only tests whether each count is positive. Records
// with identical flags can be counted together without exposing case IDs.
function classify({required, received, deleted, reversal}) {
  if (received) return 'GR_RECORDED';
  if (!required) return 'POLICY_WAIVED_GR';
  if (deleted) return 'ITEM_DELETED';
  if (reversal) return 'REVIEW_RECEIPT_REVERSAL';
  return 'UNRESOLVED_MISSING_GR';
}

async function purchaseReplay(groups, reference, progress) {
  const policyAwareBreakdown = {};
  let totalItems = 0, naiveMissing = 0;
  for (const g of groups) {
    check(Number.isSafeInteger(g.count) && g.count > 0 &&
      [g.required,g.received,g.deleted,g.reversal].every(v => typeof v === 'boolean'),
      'Invalid purchase group.');
    const key = classify(g);
    policyAwareBreakdown[key] = (policyAwareBreakdown[key] ?? 0) + g.count;
    totalItems += g.count;
    if (!g.received) naiveMissing += g.count;
    await progress(totalItems,reference.totalItems,'Applying receipt rules to purchases with the same receipt and cancellation flags.');
  }
  check(totalItems === reference.totalItems && naiveMissing === reference.naiveMissing &&
    Object.entries(reference.policyAwareBreakdown).every(([category,n]) => policyAwareBreakdown[category] === n),
    'The receipt counts differ from the desktop audit.');
  const bpi = {totalItems,naiveMissing,policyAwareBreakdown};
  return {
    title:'Purchase review finished',
    text:fmt(policyAwareBreakdown.UNRESOLVED_MISSING_GR)+' of '+fmt(totalItems)+' items still need a receipt check after applying the rules.',
    log:'Reapplied BPI 2019 rules to '+groups.length+' groups of anonymized purchase counts. No individual records are loaded.\n'+JSON.stringify(bpi,null,2),
    updates:{bpi}
  };
}

function parity(n) {
  n ^= n >> 4;
  n ^= n >> 2;
  return (n ^ (n >> 1)) & 1;
}

// Reconstruct the supplier ID from retained plan order bits. The hidden
// label is used only to generate the sample and score the decoded result.
function recover(packets, retained, length) {
  if (length < 16) return null;
  let found = null;
  for (let id = 0; id < 256; id++) {
    let i = 0;
    for (; i < length; i++) {
      const {coefficient, pad, bit} = packets[retained[i]];
      if ((parity(coefficient & id) ^ pad) !== bit) break;
    }
    if (i === length) {
      if (found !== null) return null;
      found = id;
    }
  }
  return found;
}

async function watermarkReplay({evaluation,seed,revision}, reference, progress) {
  check(globalThis.crypto?.subtle, 'Use HTTPS or localhost for this replay.');
  const {eligible,trials} = reference;
  check(eligible === evaluation.length && new Set(evaluation).size === eligible && trials === 1000,
    'The BFCL task set differs from the reference.');
  const rows = [24,eligible].flatMap(size => ['random','prefix','suffix','block'].flatMap(pattern =>
    [0,10,20,30,40,50,60,70,80,90,95,100].map(loss => ({size,pattern,loss,verifiedId:0}))));
  const payloads = evaluation.map(id=>encoder.encode(JSON.stringify(['supplier-rlnc-v1',id])));
  const retained = new Uint16Array(eligible);
  const unit = digest => new DataView(digest).getUint32(0,false) / 2**32;
  for (let trial = 0; trial < trials; trial++) {
    // Public fixture seed from the desktop BFCL replay. This key serves
    // only to reproduce this trial, never to sign or protect user data.
    const draw = name => crypto.subtle.digest('SHA-256',encoder.encode([seed,trial,name].join('|')));
    const [bytes,label,offset] = await Promise.all([draw('fixture-key'),draw('label'),draw('block')]);
    const expected = new Uint8Array(label)[0];
    const key = await crypto.subtle.importKey('raw',bytes,{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const packets = await Promise.all(evaluation.map(async (task,i) => {
      const [tag,mask] = await Promise.all([crypto.subtle.sign('HMAC',key,payloads[i]),draw('mask:'+task)]);
      const b = new Uint8Array(tag), coefficient = b[0], pad = b[1] & 1;
      return {coefficient, pad, bit:parity(coefficient & expected)^pad, random:unit(mask)};
    }));
    for (const row of rows) {
      const {size,loss,pattern} = row;
      const missing = Math.round(size*loss/100);
      const start = pattern==='prefix' ? 0 : pattern==='suffix' ? size-missing :
        Math.floor(unit(offset)*(size-missing+1));
      let length = 0;
      for (let i = 0; i < size; i++) {
        const erase = pattern==='random' ? packets[i].random < loss/100 : i>=start && i<start+missing;
        if (!erase) retained[length++] = i;
      }
      const actual = recover(packets, retained, length);
      check(actual === null || actual === expected, 'A recovered identifier differed from its source.');
      if (actual === expected) row.verifiedId++;
    }
    if (trial===0 || (trial+1)%100===0)
      await progress(trial+1,trials,'Removing plans and checking whether the supplier can still be identified.');
  }
  const matches = rows.every(r => reference.rows.some(x =>
    x.size === r.size && x.loss === r.loss && x.pattern === r.pattern && x.verifiedId === r.verifiedId));
  check(rows.length===reference.rows.length && matches,'Recovery counts differ from the desktop experiment.');
  return {
    title:'The recovery chart is ready',
    text:fmt(trials)+' trials across '+rows.length+' conditions matched the desktop recovery counts.',
    log:'Recalculated the order-bit recovery test using '+eligible+' BFCL V4 task identifiers. No external tools were called. The desktop application separately validates the source calls and control trials.\n'+
      'BFCL revision '+revision+'\nTrial seed '+seed+'\n'+JSON.stringify(rows),
    updates:{external:{eligible,trials,rows}}
  };
}

export async function replayDataset(id,data,progress = async()=>{}) {
  if (id === 'deadlines') return deliveryReplay(data,progress);
  check(id === 'bpi' || id === 'features-external','Unknown dataset replay.');
  const response = await fetch(new URL('./dataset-inputs.json',import.meta.url));
  check(response.ok,'Could not load the dataset inputs. Refresh and try again.');
  const inputs = await response.json();
  if (id === 'bpi') return purchaseReplay(inputs.bpi,data.bpi,progress);
  return watermarkReplay(inputs.bfcl,data.external,progress);
}
