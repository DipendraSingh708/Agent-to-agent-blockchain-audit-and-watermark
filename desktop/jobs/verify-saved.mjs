import {dataRoot,resultsRoot} from '../paths.mjs';
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { latestLive, openReport, verifyArchive } from '../lib/archive.mjs';

const runs = process.argv[2] ? [await openReport(process.argv[2])] : Object.values(await latestLive());
assert.ok(runs.length,'Run node jobs/run.mjs ganache 24 first');
const results = [];
for (const run of runs) {
  results.push(await verifyArchive(run));
  console.log('Archives checked',results.length,'of',runs.length);
}
console.table(results);
const folder = new URL('validation/', resultsRoot);
await mkdir(folder,{recursive:true});
await writeFile(new URL('archive-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json',folder),
  JSON.stringify({method:'Offline journal, signatures, receiver stores and saved commitments. No new chain query or secret-key decoding.', results},null,2)+'\n');
