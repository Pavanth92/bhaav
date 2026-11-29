import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from './db.js';
import { loadConfig } from './config.js';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(here, '..', 'public');

export function createApp({ db, config }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => {
    let dbOk = false;
    try {
      dbOk = db.prepare('SELECT 1 AS ok').get().ok === 1;
    } catch {
      dbOk = false;
    }
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      mode: config.mode,
      simulated: config.mode === 'demo',
      db: dbOk ? 'ok' : 'error',
    });
  });

  app.use(express.static(PUBLIC_DIR));
  return app;
}

// Start the server only when run directly (not when imported by tests).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = loadConfig();
  const db = openDb();
  const app = createApp({ db, config });
  const server = app.listen(config.port, () => {
    console.log(`Bhaav listening on http://localhost:${config.port} (mode: ${config.mode})`);
    if (config.requested === 'live' && config.missing.length) {
      console.log(`MODE=live requested but missing ${config.missing.join(', ')}; running DEMO (simulated).`);
    }
  });
  const shutdown = () => server.close(() => { db.close(); process.exit(0); });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
