// A small SMTP client: implicit TLS (port 465) or STARTTLS, with AUTH PLAIN/LOGIN.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import os from 'node:os';

function reader(socket) {
  let buffer = '';
  const waiting = [];
  const lines = [];
  const onData = (d) => {
    buffer += d.toString('utf8');
    let i;
    while ((i = buffer.indexOf('\r\n')) >= 0) {
      lines.push(buffer.slice(0, i));
      buffer = buffer.slice(i + 2);
    }
    flush();
  };
  const flush = () => {
    // A reply is complete when a line has a space after the code ("250 OK").
    while (waiting.length) {
      const end = lines.findIndex((l) => /^\d{3}( |$)/.test(l));
      if (end < 0) return;
      const reply = lines.splice(0, end + 1);
      const code = +reply[reply.length - 1].slice(0, 3);
      waiting.shift().resolve({ code, text: reply.map((l) => l.slice(4)).join('\n') });
    }
  };
  socket.on('data', onData);
  socket.on('error', (e) => waiting.splice(0).forEach((w) => w.reject(e)));
  socket.on('close', () => waiting.splice(0).forEach((w) => w.reject(new Error('SMTP connection closed'))));
  return {
    next() {
      return new Promise((resolve, reject) => {
        waiting.push({ resolve, reject });
        flush();
      });
    },
    detach() {
      socket.off('data', onData);
    },
  };
}

function connect(opts) {
  return new Promise((resolve, reject) => {
    const s = opts.secure
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host, rejectUnauthorized: !opts.allowInvalidCert })
      : net.connect({ host: opts.host, port: opts.port });
    s.setTimeout(opts.timeout ?? 20000, () => s.destroy(new Error('SMTP timed out')));
    s.once(opts.secure ? 'secureConnect' : 'connect', () => resolve(s));
    s.once('error', reject);
  });
}

function encodeHeader(v) {
  return /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`;
}

export function buildMessage({ from, to, subject, text }) {
  const body = Buffer.from(text, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${os.hostname() || 'tally'}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '',
  ].join('\r\n');
}

function address(s) {
  const m = /<([^>]+)>/.exec(s);
  return (m ? m[1] : s).trim();
}

export async function sendMail(opts, message) {
  // A line break in an address would let it smuggle extra SMTP commands or headers.
  for (const v of [message.from, ...[].concat(message.to)]) {
    if (/[\r\n]/.test(String(v ?? ''))) throw new Error('Email addresses can’t contain line breaks');
  }
  const port = +opts.port || (opts.secure ? 465 : 587);
  let socket = await connect({ ...opts, port, secure: !!opts.secure });
  let r = reader(socket);
  const cmd = async (line, expect) => {
    if (line != null) socket.write(line + '\r\n');
    const res = await r.next();
    const ok = Array.isArray(expect) ? expect.includes(res.code) : res.code === expect;
    if (!ok) throw new Error(`SMTP: ${res.code} ${res.text}`);
    return res;
  };
  try {
    await cmd(null, 220);
    const name = 'tally.local';
    let ehlo = await cmd(`EHLO ${name}`, 250);
    if (!opts.secure && /STARTTLS/i.test(ehlo.text)) {
      await cmd('STARTTLS', 220);
      r.detach();
      socket = tls.connect({ socket, servername: opts.host, rejectUnauthorized: !opts.allowInvalidCert });
      await new Promise((res, rej) => { socket.once('secureConnect', res); socket.once('error', rej); });
      r = reader(socket);
      ehlo = await cmd(`EHLO ${name}`, 250);
    } else if (!opts.secure && opts.user && !opts.allowInsecure) {
      throw new Error('SMTP server does not offer STARTTLS; refusing to send the password in clear text');
    }
    if (opts.user) {
      if (/AUTH[^\n]*PLAIN/i.test(ehlo.text)) {
        await cmd(`AUTH PLAIN ${Buffer.from(`\0${opts.user}\0${opts.pass ?? ''}`).toString('base64')}`, 235);
      } else {
        await cmd('AUTH LOGIN', 334);
        await cmd(Buffer.from(opts.user).toString('base64'), 334);
        await cmd(Buffer.from(opts.pass ?? '').toString('base64'), 235);
      }
    }
    await cmd(`MAIL FROM:<${address(message.from)}>`, 250);
    for (const rcpt of String(message.to).split(',').map((s) => s.trim()).filter(Boolean)) {
      await cmd(`RCPT TO:<${address(rcpt)}>`, [250, 251]);
    }
    await cmd('DATA', 354);
    const data = buildMessage(message).replace(/^\./gm, '..');
    await cmd(`${data}\r\n.`, 250);
    socket.write('QUIT\r\n');
  } finally {
    socket.end();
  }
}
