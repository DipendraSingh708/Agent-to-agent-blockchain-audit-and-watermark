import {dataRoot,resultsRoot} from './paths.mjs';
import { runBpi2019StreamingPolicyEvaluation } from './lib/bpi.mjs';
import { writeFile, rename } from 'node:fs/promises';
let processed=0;
const result = await runBpi2019StreamingPolicyEvaluation(()=>{
  if(++processed%25000===0)console.log('Purchases checked',processed);
});
const file = new URL('validation/bpi.json', resultsRoot);
const temp = new URL('pending-bpi.json',file);
await writeFile(temp, JSON.stringify(result,null,2));
await rename(temp,file);
console.table(result.policyAwareBreakdown);
