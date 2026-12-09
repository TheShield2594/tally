import http from 'node:http';
import path from 'node:path';
import { createApp } from './app.js';
import { startScheduler } from './lib/notify.js';

const flag = (name) => ['1', 'true', 'yes', 'on'].includes(String(process.env[name] || '').toLowerCase());
const port = Number(process.env.PORT) || 8080;
const host = process.env.HOST || '0.0.0.0';
const dataDir = path.resolve(process.env.DATA_DIR || './data');
const demo = flag('DEMO');

const app = createApp({
  dataDir,
  trustProxy: flag('TRUST_PROXY'),
  ratesUrl: process.env.RATES_URL || undefined,
  demo,
  pushSubject: process.env.PUSH_CONTACT || undefined,
  pushAllowAnyEndpoint: flag('PUSH_ALLOW_ANY_ENDPOINT'),
});

const server = http.createServer((req, res) => app.handle(req, res));
server.listen(port, host, () => {
  console.log(`Tally is running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port} (data in ${dataDir})${demo ? ' in demo mode: sign in with demo / demo' : ''}`);
});

const stopScheduler = process.env.REMINDERS === 'off'
  ? () => {}
  : startScheduler(app.db, { push: app.push, skipUser: app.isDemoUserId });

// In demo mode the shared account is rebuilt on a timer.
let demoTimer;
if (demo) {
  // setInterval can't wait longer than about 24.8 days (2^31 - 1 ms).
  const minutes = Math.min(Math.max(5, Number(process.env.DEMO_RESET_MINUTES) || 60), Math.floor(2147483647 / 60000));
  demoTimer = setInterval(() => {
    try {
      app.resetDemo();
      console.log('Demo data reset');
    } catch (err) {
      console.error('Demo reset failed:', err);
    }
  }, minutes * 60000);
  demoTimer.unref();
}

const shutdown = () => {
  stopScheduler();
  clearInterval(demoTimer);
  server.close(() => {
    app.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
