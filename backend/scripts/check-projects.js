import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

assert.ok(process.env.MONGODB_URI, 'Configure a dedicated Atlas test database in .env first.');
const productionCheck = process.argv.includes('--production');
const demoOrigin = 'https://cloud-code-runner.example';
if (productionCheck) {
  const testDatabase = /^mongodb(?:\+srv)?:\/\/[^/?#]+\/cloud_code_runner_test(?:\?|$)/;
  assert.ok(testDatabase.test(process.env.MONGODB_URI), 'Use the dedicated cloud_code_runner_test database for this check.');
  process.env.NODE_ENV = 'production';
  process.env.FRONTEND_ORIGIN = demoOrigin;
}
process.env.PORT = '0';
const { server } = await import('../src/server.js');
if (!server.listening) await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/api`;

async function request(path, expectedStatus, { method = 'GET', body, token, origin = productionCheck ? demoOrigin : undefined } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(origin && { Origin: origin }),
      ...(method === 'OPTIONS' && { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(path === '/run' ? 75_000 : 15_000),
  });
  const result = response.status === 204 ? null : await response.json();
  assert.equal(response.status, expectedStatus, `${method} ${path} ${JSON.stringify(result)}`);
  if (origin) assert.equal(response.headers.get('access-control-allow-origin'), origin === demoOrigin ? demoOrigin : null);
  if (method === 'OPTIONS' && response.ok) {
    assert.match(response.headers.get('access-control-allow-headers'), /Authorization/i);
    assert.match(response.headers.get('access-control-allow-methods'), /POST/i);
  }
  return result;
}

const credentials = () => ({ email: `${randomUUID()}@example.test`, password: randomUUID() });
const alice = credentials();
const bob = credentials();
let ownerToken;
let projectPath;

try {
  await request('/health', 200);
  if (productionCheck) {
    await request('/run', 204, { method: 'OPTIONS' });
    await request('/run', 403, { method: 'OPTIONS', origin: 'https://other.example' });
    await request('/run', 401, { method: 'POST', body: { language: 'python', code: 'print(42)' } });
    await request('/run', 401, { method: 'POST', token: 'invalid', body: { language: 'python', code: 'print(42)' } });
  }
  await request('/projects', 401);
  await request('/auth/register', 201, { method: 'POST', body: alice });
  await request('/auth/register', 409, { method: 'POST', body: alice });
  const { token: otherToken } = await request('/auth/register', 201, { method: 'POST', body: bob });
  const login = await request('/auth/login', 200, { method: 'POST', body: alice });
  ownerToken = login.token;

  const original = { name: 'Isolation check', language: 'python', code: 'print(42)' };
  const project = await request('/projects', 201, { method: 'POST', body: original, token: ownerToken });
  projectPath = `/projects/${project._id}`;
  assert.deepEqual(await request('/projects', 200, { token: otherToken }), []);
  await request(projectPath, 404, { token: otherToken });
  await request(projectPath, 404, { method: 'PUT', body: original, token: otherToken });
  await request(projectPath, 404, { method: 'DELETE', token: otherToken });
  assert.equal((await request(projectPath, 200, { token: ownerToken })).name, original.name);
  const updated = await request(projectPath, 200, { method: 'PUT', body: { ...original, name: 'Updated' }, token: ownerToken });
  assert.equal(updated.name, 'Updated');
  await request(projectPath, 204, { method: 'DELETE', token: ownerToken });
  await request(projectPath, 404, { token: ownerToken });
  projectPath = undefined;
  console.log('Signup, login, project CRUD, and cross-account isolation passed.');
  if (productionCheck) {
    for (const [language, code] of [['python', 'print(42)'], ['javascript', 'console.log(42);']]) {
      const result = await request('/run', 200, { method: 'POST', token: ownerToken, body: { language, code } });
      assert.deepEqual(result, { status: 'ok', exitCode: 0, stdout: '42\n', stderr: '' });
    }
    console.log('Production CORS, run authentication, and both Docker runtimes passed.');
  }
} finally {
  try {
    if (projectPath) await request(projectPath, 204, { method: 'DELETE', token: ownerToken });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
