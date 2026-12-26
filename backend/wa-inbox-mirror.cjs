/*
 * Matheesha Inbox connector.
 * Load it as the FIRST line of the server file:  require('./wa-inbox-mirror.cjs');
 * It watches this program's own calls to Meta's "send message" address and, after Meta has accepted a
 * message, posts a copy to the inbox. Sending itself is untouched, and an inbox problem never affects it.
 *
 * .env:  WA_INBOX_URL=https://inbox.codedge.tech
 *        WA_INBOX_KEY=<INBOX_OUTBOUND_KEY of the inbox>
 *        WA_INBOX_SOURCE=MillEdge            (name shown on the message)
 * Without URL and KEY it does nothing, so other clients are never copied.
 */
'use strict';
const https = require('https');
const zlib = require('zlib');

// Only these numbers are ever copied (Flour Mill, Rice Mill).
const PHONE_IDS = () => (process.env.WA_INBOX_PHONE_IDS || '1298402323363963,1446354515223997').split(',').map(s => s.trim());
const settings = () => ({ url: (process.env.WA_INBOX_URL || '').trim().replace(/\/+$/, ''), key: (process.env.WA_INBOX_KEY || '').trim(), source: (process.env.WA_INBOX_SOURCE || 'System').trim() });

const realRequest = https.request;

function post(url, key, body) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http://') ? require('http').request : realRequest;
    const req = mod(url + '/hooks/outbound', { method: 'POST', timeout: 15000, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-inbox-key': key } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function copy(phoneId, requestText, responseText) {
  const { url, key, source } = settings();
  if (!url || !key) return;
  const payload = JSON.parse(requestText), reply = JSON.parse(responseText);
  const wamid = reply.messages && reply.messages[0] && reply.messages[0].id;
  if (!wamid) return; // "mark as read" and refused messages
  const wa_id = (reply.contacts && reply.contacts[0] && reply.contacts[0].wa_id) || payload.to;
  const body = JSON.stringify({ phone_number_id: phoneId, wamid, wa_id, payload, source, sent_at: new Date().toISOString() });
  for (const wait of [0, 5000, 30000, 120000]) {
    if (wait) await new Promise(r => { const t = setTimeout(r, wait); if (t.unref) t.unref(); });
    try {
      const code = await post(url, key, body);
      if (code < 300) return;
      if (code < 500 && code !== 429) return console.warn(`[inbox-mirror] inbox refused the copy (${code}${code === 401 ? ' - check WA_INBOX_KEY' : ''})`);
    } catch (e) { if (wait === 120000) console.warn('[inbox-mirror] inbox not reachable:', e.message); }
  }
}
const safeCopy = (...a) => { copy(...a).catch(e => console.warn('[inbox-mirror]', e.message)); };

function sendTarget(host, path, method) {
  if (String(method || 'GET').toUpperCase() !== 'POST' || String(host).split(':')[0] !== 'graph.facebook.com') return null;
  const m = /^\/(?:v[\d.]+\/)?(\d+)\/messages\/?(?:\?|$)/.exec(path || '');
  return m && PHONE_IDS().includes(m[1]) ? m[1] : null;
}

/* built-in fetch */
if (typeof globalThis.fetch === 'function' && !globalThis.fetch.__inboxMirror) {
  const realFetch = globalThis.fetch;
  const wrapped = async function fetch(input, init) {
    let id = null, body = null;
    try {
      const isReq = input && typeof input === 'object' && 'url' in input;
      const u = new URL(isReq ? input.url : String(input));
      id = sendTarget(u.hostname, u.pathname, (init && init.method) || (isReq && input.method));
      if (id) {
        const b = init && init.body;
        if (typeof b === 'string') body = b;
        else if (Buffer.isBuffer(b)) body = b.toString('utf8');
        else if (!b && isReq) body = await input.clone().text();
      }
    } catch { id = null; }
    const res = await realFetch(input, init);
    if (id && body && res.ok) { try { res.clone().text().then(t => safeCopy(id, body, t), () => {}); } catch {} }
    return res;
  };
  wrapped.__inboxMirror = true;
  globalThis.fetch = wrapped;
}

/* axios, node-fetch, got, plain https */
if (!https.request.__inboxMirror) {
  const wrapped = function request(...args) {
    const req = realRequest.apply(this, args);
    try {
      const id = sendTarget(req.host || req.getHeader('host'), req.path, req.method);
      if (id) watch(req, id);
    } catch {}
    return req;
  };
  wrapped.__inboxMirror = true;
  https.request = wrapped;
  try { require('module').syncBuiltinESMExports(); } catch {}
}

function watch(req, id) {
  const sent = [], got = [];
  const keep = (list, c, enc) => { if (typeof c === 'string') list.push(Buffer.from(c, typeof enc === 'string' ? enc : 'utf8')); else if (c instanceof Uint8Array) list.push(Buffer.from(c)); };
  const write = req.write, end = req.end;
  let ending = false;
  req.write = function (c, enc, cb) { if (!ending) keep(sent, c, enc); return write.call(this, c, enc, cb); };
  req.end = function (c, enc, cb) { if (!ending) { ending = true; keep(sent, c, enc); } return end.call(this, c, enc, cb); };
  req.prependListener('response', (res) => {
    if (res.statusCode < 200 || res.statusCode > 299) return;
    const e = String(res.headers['content-encoding'] || '').toLowerCase(); // now: axios removes this header later
    const push = res.push; // read alongside the program, without taking the data from it
    res.push = function (c, enc) {
      if (c === null) {
        try {
          let b = Buffer.concat(got);
          if (e === 'gzip') b = zlib.gunzipSync(b); else if (e === 'br') b = zlib.brotliDecompressSync(b); else if (e === 'deflate') b = zlib.inflateSync(b);
          safeCopy(id, Buffer.concat(sent).toString('utf8'), b.toString('utf8'));
        } catch (err) { console.warn('[inbox-mirror]', err.message); }
      } else keep(got, c, enc);
      return push.call(this, c, enc);
    };
  });
}

// after the program has loaded its .env
setTimeout(() => { const s = settings(); console.log(s.url && s.key ? `[inbox-mirror] ON  ${s.source} -> ${s.url}` : '[inbox-mirror] off (WA_INBOX_URL / WA_INBOX_KEY not set)'); }, 3000).unref();
