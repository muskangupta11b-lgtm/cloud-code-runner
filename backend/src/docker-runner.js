import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const runtimes = new Map([
  ['python', { image: 'python:3.11-alpine', command: ['python', '-u', '/submission/main.py'], file: 'main.py' }],
  ['javascript', { image: 'node:24-alpine', command: ['node', '/submission/main.js'], file: 'main.js' }],
]);

const outputLimit = 64 * 1024;
const createTimeout = 45_000;

function docker(args, { stdin, timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { shell: false, windowsHide: true });
    const stdout = [];
    const stderr = [];
    let remaining = outputLimit;
    let stoppedBy;

    function stop(reason) {
      if (stoppedBy) return;
      stoppedBy = reason;
      child.kill();
    }

    const timer = setTimeout(() => stop('timeout'), timeout);
    for (const [stream, output] of [[child.stdout, stdout], [child.stderr, stderr]]) {
      stream.on('data', chunk => {
        if (remaining > 0) output.push(chunk.subarray(0, remaining));
        if (chunk.length > remaining) stop('output_limit');
        remaining = Math.max(0, remaining - chunk.length);
      });
    }

    // A program may exit without reading its input.
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') stop('stdin_error');
    });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', exitCode => {
      clearTimeout(timer);
      resolve({
        exitCode,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        stoppedBy,
      });
    });
    child.stdin.end(stdin);
  });
}

export async function runCode({ language, code, stdin }) {
  const runtime = runtimes.get(language);
  const directory = await mkdtemp(join(tmpdir(), 'cloud-code-runner-'));
  const container = `cloud-code-runner-${randomUUID()}`;
  let needsCleanup = false;

  try {
    const source = join(directory, runtime.file);
    await writeFile(source, code, { mode: 0o600 });
    // The directory stays private on the host. The bind-mounted file must be
    // readable by the container's non-root UID even under a restrictive umask.
    await chmod(source, 0o644);
    const created = await docker([
      'create', '--name', container, '--label', 'cloud-code-runner.local=true',
      '--interactive', '--pull=never', '--network=none', '--read-only',
      '--memory=128m', '--memory-swap=128m', '--cpus=0.5', '--pids-limit=32',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534',
      '--log-driver=none', '--mount', `type=bind,source=${source},target=/submission/${runtime.file},readonly`,
      runtime.image, ...runtime.command,
    ], { timeout: createTimeout });
    needsCleanup = created.exitCode === 0 || Boolean(created.stoppedBy);
    if (created.exitCode !== 0 || created.stoppedBy) {
      const detail = created.stoppedBy === 'timeout'
        ? `Docker did not create the container within ${createTimeout / 1000}s`
        : created.stoppedBy ?? created.stderr.trim();
      throw new Error(`Docker create failed for ${runtime.image}: ${detail}`);
    }

    const result = await docker(['start', '--attach', '--interactive', container], { stdin, timeout: 5000 });
    if (result.stoppedBy === 'stdin_error') throw new Error('Could not write to Docker stdin');
    if (result.stoppedBy) {
      return { status: result.stoppedBy, exitCode: null, stdout: result.stdout, stderr: result.stderr };
    }

    // Inspect the actual workload exit code independently of the Docker CLI status.
    const inspected = await docker(['inspect', '--format', '{{.State.Status}} {{.State.ExitCode}}', container]);
    const exited = /^exited (\d+)$/.exec(inspected.stdout.trim());
    if (inspected.exitCode !== 0 || !exited) throw new Error('Docker workload did not exit normally');
    const exitCode = Number(exited[1]);
    return { status: exitCode === 0 ? 'ok' : 'runtime_error', exitCode, stdout: result.stdout, stderr: result.stderr };
  } finally {
    try {
      if (needsCleanup) {
        const removed = await docker(['rm', '--force', container]);
        if (removed.exitCode !== 0 && !/No such container/i.test(removed.stderr)) {
          throw new Error(`Could not remove Docker container ${container}: ${removed.stderr.trim()}`);
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
