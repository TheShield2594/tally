import http from 'node:http';
import path from 'node:path';
import { createApp } from './app.js';
import { startScheduler } from './lib/notify.js';

const port = Number(process.env.PORT) || 8080;
const host = process.env.HOST || '0.0.0.0';
const dataDir = path.resolve(process.env.DATA_DIR || './data');

const app = createApp({
  dataDir,
  trustProxy: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
  ratesUrl: process.env.RATES_URL || undefined,
});

const server = http.createServer((req, res) => app.handle(req, res));
server.listen(port, host, () => {
  console.log(`Tally is running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port} (data in ${dataDir})`);
});

const stopScheduler = process.env.REMINDERS === 'off' ? () => {} : startScheduler(app.db);

const shutdown = () => {
  stopScheduler();
  server.close(() => {
    app.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
