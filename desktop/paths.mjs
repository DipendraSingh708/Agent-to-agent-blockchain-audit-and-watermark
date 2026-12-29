import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
export const dataRoot=pathToFileURL(join(process.env.A2A_HOME,'datasets')+'/');
export const resultsRoot=pathToFileURL(join(process.env.A2A_HOME,'results')+'/');
