import { spawn } from 'node:child_process';
import { openSync, closeSync, watchFile, unwatchFile, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialize, local } from './init.mjs';

const mode = process.argv[2] ?? 'single';
if (!['single','four'].includes(mode)) throw Error('Use single or four');
const java = process.env.A2A_JAVA || 'java';
const home = process.env.A2A_BESU_HOME;
if (!home || !existsSync(join(home,'lib'))) throw Error('Set A2A_BESU_HOME to a Besu 24.12.2 installation with a lib folder.');
const children = [];
const control = join(local, mode, 'control');
if (process.argv[3] === 'stop') {
  writeFileSync(control, 'stop');
  process.exit(0);
}
const { dir, count } = initialize(mode);
if (existsSync(join(dir, 'data0'))) console.log('Reusing existing database.');
writeFileSync(control, 'run');
watchFile(control, { interval: 1000 }, () => {
  if (readFileSync(control, 'utf8') === 'stop') stop();
});
let stopping = false;

function stop() {
  unwatchFile(control);
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('exit', stop);

for (let i = 0; i < count; i++) {
  const log = join(dir, 'node' + i + '.log');
  const fd = openSync(log, 'a');
  const child = spawn(java, [
    '-Xms48m', '-Xmx160m', '-XX:TieredStopAtLevel=1', '-XX:ActiveProcessorCount=2', '-XX:+UseSerialGC',
    '-Dvertx.disableFileCPResolving=true', '-Dbesu.home=' + home, '-Dlog4j.shutdownHookEnabled=false',
    '-Djava.util.logging.manager=org.apache.logging.log4j.jul.LogManager',
    '--add-opens=java.base/sun.security.provider=ALL-UNNAMED', '--add-opens=java.base/java.util=ALL-UNNAMED',
    '--add-exports=java.base/jdk.internal.misc=ALL-UNNAMED', '--add-opens=java.base/java.nio=ALL-UNNAMED',
    '-Dio.netty.tryReflectionSetAccessible=true', '-cp', join(home, 'lib', '*'), 'org.hyperledger.besu.Besu',
    '--genesis-file=genesis.json', '--data-path=data' + i, '--node-private-key-file=node' + i + '.key',
    '--static-nodes-file=peers' + i + '.json', '--discovery-enabled=false', '--nat-method=NONE',
    '--p2p-host=127.0.0.1', '--p2p-interface=127.0.0.1', '--p2p-port=' + (30303 + i),
    '--rpc-http-enabled', '--rpc-http-host=127.0.0.1', '--rpc-http-port=' + (8545 + i),
    '--rpc-http-api=ETH,NET,WEB3,QBFT', '--min-gas-price=0', '--sync-mode=FULL',
  ], { cwd: dir, windowsHide: true, stdio: ['ignore', fd, fd] });
  closeSync(fd);
  children.push(child);
  console.log('Validator', i, 'PID', child.pid, 'log', log);
  child.on('error', err => { console.error(err.message); process.exitCode = 1; stop(); });
  child.on('exit', code => {
    if (stopping) return;
    console.error('Validator', i, 'exited', code, 'see', log);
    process.exitCode = 1;
    stop();
  });
}
