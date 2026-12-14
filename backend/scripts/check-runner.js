import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { runtimes } from '../src/docker-runner.js';

function dockerCheck(args, failureMessage) {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000, windowsHide: true }).trim();
  } catch (error) {
    throw new Error(failureMessage, { cause: error });
  }
}

const engine = dockerCheck(['version', '--format', '{{.Server.Os}}'], 'Could not reach the Docker engine. Check that Docker Desktop is ready.');
assert.equal(engine, 'linux', 'Switch Docker Desktop to Linux containers.');
for (const { image } of runtimes.values()) {
  dockerCheck(['image', 'inspect', '--format', '{{.Id}}', image], `Could not inspect ${image}. Run docker pull ${image} and retry.`);
}
console.log('Docker Linux engine and runtime images are ready');

process.env.PORT = '0';
const { server } = await import('../src/server.js');
const closeServer = () => new Promise(resolve => server.close(resolve));
if (!server.listening) await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/api/run`;

async function run(language, code, stdin = '', expectedHttpStatus = 200) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language, code, stdin }),
    signal: AbortSignal.timeout(75_000),
  });
  const result = await response.json();
  assert.equal(response.status, expectedHttpStatus, JSON.stringify(result));
  return result;
}

try {
  await checkRunner();
} finally {
  await closeServer();
}

async function checkRunner() {
  await run('unsupported', 'test', '', 400);

  for (const [language, code] of [
    ['python', 'import sys\nprint(input())\nprint("diagnostic", file=sys.stderr)'],
    ['javascript', 'console.log(require("node:fs").readFileSync(0, "utf8").trim()); console.error("diagnostic");'],
  ]) {
    const result = await run(language, code, 'Ada\n');
    assert.deepEqual(result, { status: 'ok', exitCode: 0, stdout: 'Ada\n', stderr: 'diagnostic\n' });
    console.log(`${language}: stdin, stdout and stderr passed`);
  }

  const failure = await run('python', 'raise SystemExit(7)');
  assert.equal(failure.status, 'runtime_error');
  assert.equal(failure.exitCode, 7);

  assert.equal((await run('javascript', 'while (true) {}')).status, 'timeout');
  const overflow = await run('python', 'print("x" * 100000)');
  assert.equal(overflow.status, 'output_limit');
  assert.equal(Buffer.byteLength(overflow.stdout + overflow.stderr), 64 * 1024);

  const containers = dockerCheck(['ps', '-aq', '--filter', 'label=cloud-code-runner.local=true'], 'Could not check for leftover runner containers.');
  assert.equal(containers, '', 'Runner containers were left behind');
  console.log('Runtime exit, timeout, output limit and container cleanup passed');
}
