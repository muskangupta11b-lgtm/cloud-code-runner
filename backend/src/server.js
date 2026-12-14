import express from 'express';
import { runCode, runtimes } from './docker-runner.js';

const app = express();
const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const production = process.env.NODE_ENV === 'production';
const frontendOrigin = process.env.FRONTEND_ORIGIN;
const { MONGODB_URI: uri, JWT_SECRET: secret } = process.env;

if (production) {
  if (!uri || !secret || !frontendOrigin) {
    throw new Error('Production requires MONGODB_URI, JWT_SECRET, and FRONTEND_ORIGIN.');
  }
  const url = new URL(frontendOrigin);
  if (url.origin !== frontendOrigin || url.protocol !== 'https:') {
    throw new Error('FRONTEND_ORIGIN must be an HTTPS origin without a trailing slash.');
  }
}

if (frontendOrigin) {
  app.use('/api', (req, res, next) => {
    res.vary('Origin');
    const origin = req.get('Origin');
    if (!origin) return next();
    if (origin !== frontendOrigin) return res.status(403).json({ error: 'Origin not allowed.' });
    res.set('Access-Control-Allow-Origin', frontendOrigin);
    if (req.method !== 'OPTIONS') return next();
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    return res.status(204).end();
  });
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

const accounts = uri || secret
  ? await (await import('./accounts.js')).createAccountRouter({ uri, secret })
  : null;
if (accounts) app.use('/api', accounts.router);

let running = false;

const runMiddleware = production ? [accounts.requireAccount] : [];
app.post('/api/run', ...runMiddleware, express.json({ limit: '192kb' }), async (req, res) => {
  const { language, code, stdin = '' } = req.body ?? {};
  if (!runtimes.has(language) || typeof code !== 'string' || !code.trim() ||
      Buffer.byteLength(code) > 32 * 1024 || typeof stdin !== 'string' || Buffer.byteLength(stdin) > 8 * 1024) {
    return res.status(400).json({ error: 'Provide python or javascript, nonempty code up to 32 KiB, and optional stdin up to 8 KiB.' });
  }
  if (running) return res.status(429).json({ error: 'A run is already in progress.' });

  running = true;
  try {
    res.json(await runCode({ language, code, stdin }));
  } catch (error) {
    console.error(error);
    res.status(503).json({ error: 'The local Docker runner could not complete the request. Check the API terminal.' });
  } finally {
    running = false;
  }
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large.' });
  console.error(error.name, error.code ?? '');
  return res.status(500).json({ error: 'Unexpected server error.' });
});

export const server = app.listen(port, host, (error) => {
  if (error) {
    console.error(`Could not start Cloud Code Runner API on ${host}:${port} (${error.code}): ${error.message}`);
    process.exitCode = 1;
    if (accounts) void accounts.close();
    return;
  }

  console.log(`Cloud Code Runner API listening at http://${host}:${server.address().port}`);
});

if (accounts) server.once('close', () => void accounts.close());
