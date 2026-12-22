import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

/** Start a Tally server on a random port with a fixed "today". */
export async function startServer({ today = '2026-06-15', demo = false } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-test-'));
  const state = { today };
  const app = createApp({ dataDir, demo, today: () => state.today });
  const server = http.createServer((req, res) => app.handle(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    app,
    state,
    async close() {
      await new Promise((r) => server.close(r));
      app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
    client() {
      let cookie = '';
      const call = async (method, url, body, { raw, headers = {} } = {}) => {
        const res = await fetch(base + url, {
          method,
          headers: { 'X-Tally': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
          body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
        });
        const set = res.headers.get('set-cookie');
        if (set) cookie = set.split(';')[0];
        const text = await res.text();
        let data = text;
        try { data = JSON.parse(text); } catch {}
        return { status: res.status, data, headers: res.headers };
      };
      return {
        get: (u, o) => call('GET', u, undefined, o),
        post: (u, b = {}, o) => call('POST', u, b, o),
        put: (u, b = {}, o) => call('PUT', u, b, o),
        del: (u, o) => call('DELETE', u, undefined, o),
        get cookie() { return cookie; },
      };
    },
  };
}
