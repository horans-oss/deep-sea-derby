// Deep Sea Derby demo server.
// Serves the page, runs the shared derby (clock, pot, simulated fleet, the draw),
// relays every phone's state to the lounge screen, and keeps guest photos in memory.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT ?? 3000);
const ROOT = path.resolve(process.env.DSD_ROOT ?? process.cwd());
const PAGE = path.join(ROOT, 'public', 'index.html');
/** Optional: a code guests type to join. Leave unset for an open demo. */
const ACCESS_CODE = (process.env.ACCESS_CODE ?? '').trim();
/** Code for the presenter controls on the lounge screen. Unset = anyone can use them. */
const HOST_CODE = (process.env.HOST_CODE ?? '').trim();

const PRICE = 5, DUR = 4 * 60 * 1000, AUTO_LAND = 45000;
const SPECIES = [['Mahi-mahi', 10, 35], ['Yellowfin tuna', 20, 90], ['Red snapper', 4, 18], ['Wahoo', 15, 60], ['Grouper', 8, 40], ['Barracuda', 5, 30]];
const rnd = (a, b) => a + Math.random() * (b - a), ri = (a, b) => Math.floor(rnd(a, b + 1));
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---------- the derby ----------
function newDerby(no, realOnly = true) {
  return { no, sim: 7296, phase: 'open', endsAt: Date.now() + DUR, winner: null, phaseAt: Date.now(), feed: [], realOnly, mr: 0, next: 0, drawFrom: 0 };
}
let E = newDerby(1);
const clients = new Map(); // ws -> {id, role, host, p:{}}
let wall = []; // [{id, cabin, f, lb}]
const photos = new Map(); // id -> Buffer
const seenCatch = new Map(), seenPhoto = new Map();

const phones = () => [...clients.values()].filter((c) => c.role === 'phone');
const entries = () => phones().filter((c) => +c.p.no === E.no && +c.p.lines > 0)
  .map((c) => ({ cabin: +c.p.cabin || 0, id: c.id, lines: Math.min(+c.p.lines || 0, 500) }));
const realLines = () => entries().reduce((a, e) => a + e.lines, 0);
const pot = () => (E.sim + realLines()) * PRICE / 2;

function simCatch() {
  const s = SPECIES[ri(0, SPECIES.length - 1)];
  E.feed.unshift({ c: ri(1000, 9999), f: s[0], lb: ri(s[1], s[2]) });
  E.feed.length = Math.min(E.feed.length, 6);
}
function startDraw() {
  const list = entries(), real = list.reduce((a, e) => a + e.lines, 0);
  const total = real + (E.realOnly && real > 0 ? 0 : E.sim);
  let r = Math.random() * total, w = null;
  for (const e of list) { if (r < e.lines) { w = { cabin: e.cabin, id: e.id }; break; } r -= e.lines; }
  E.winner = w || { cabin: ri(1000, 9999), id: null };
  E.phase = 'draw'; E.phaseAt = Date.now(); E.endsAt = Date.now(); E.drawFrom = total; E.mr = 0;
}
function tick() {
  const now = Date.now();
  if (E.phase === 'open') {
    E.sim += ri(0, 3);
    if (now > E.next) { simCatch(); E.next = now + rnd(3500, 7000); }
    if (now >= E.endsAt) startDraw();
  } else if (E.phase === 'draw' && now - E.phaseAt > 4500) { E.phase = 'reel'; E.phaseAt = now; E.mr = 0; }
  else if (E.phase === 'reel') {
    const w = E.winner.id && [...clients.values()].find((c) => c.id === E.winner.id);
    if (w) { if (typeof w.p.mr === 'number') E.mr = Math.max(E.mr, Math.min(1, w.p.mr)); if (+w.p.landed === E.no) E.mr = 1; }
    else E.mr = Math.min(1, (now - E.phaseAt) / 7000);
    if (E.mr >= 1 || now - E.phaseAt > AUTO_LAND) { E.mr = 1; E.phase = 'landed'; E.phaseAt = now; }
  }
}

function stateFor(c) {
  const ph = phones().filter((x) => +x.p.no === E.no && +x.p.lines > 0).slice(0, 7).map((x) => ({
    cabin: +x.p.cabin || 0, rl: typeof x.p.rl === 'number' ? x.p.rl : null, rs: typeof x.p.rs === 'number' ? x.p.rs : null }));
  return {
    t: 'state', you: c.id, no: E.no, pot: pot(), lines: E.sim + realLines(), left: Math.max(0, E.endsAt - Date.now()),
    phase: E.phase, winner: E.winner && { cabin: E.winner.cabin, peer: E.winner.id }, mr: E.mr, drawFrom: E.drawFrom,
    realOnly: E.realOnly, feed: E.feed.slice(0, 4), phones: ph, phoneCount: entries().length, wall: wall.slice(0, 4),
    host: c.host, joinCode: c.host || !HOST_CODE ? ACCESS_CODE : undefined,
  };
}
function send(ws, msg) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); }
function broadcast() { for (const [ws, c] of clients) send(ws, stateFor(c)); }

function onPresence(c, p) {
  // merge, keeping only small plain values
  for (const [k, v] of Object.entries(p || {})) {
    if (!['cabin', 'lines', 'no', 'rl', 'rs', 'mr', 'landed', 'c', 'photo'].includes(k)) continue;
    if (v === null) delete c.p[k]; else c.p[k] = v;
  }
  const ct = c.p.c;
  if (ct && ct.t && seenCatch.get(c.id) !== ct.t) {
    seenCatch.set(c.id, ct.t);
    E.feed.unshift({ c: +c.p.cabin || 0, f: String(ct.f).slice(0, 24), lb: +ct.lb || 0, you: 1 });
    E.feed.length = Math.min(E.feed.length, 6);
  }
  const q = c.p.photo;
  if (q && typeof q.id === 'string' && photos.has(q.id) && seenPhoto.get(c.id) !== q.t) {
    seenPhoto.set(c.id, q.t);
    if (!wall.some((w) => w.id === q.id)) { wall.unshift({ id: q.id, cabin: +c.p.cabin || 0, f: String(q.f || '').slice(0, 40), lb: +q.lb || 0 }); wall = wall.slice(0, 12); }
  }
}
function onHost(c, cmd, arg) {
  if (!c.host) return;
  if (cmd === 'weigh' && E.phase === 'open') E.endsAt = Date.now();
  if (cmd === 'min' && E.phase === 'open') E.endsAt += 60000;
  if (cmd === 'realOnly') E.realOnly = !!arg;
  if (cmd === 'land' && E.phase === 'reel') E.mr = 1;
  if (cmd === 'new') { E = newDerby(E.no + 1, E.realOnly); }
  if (cmd === 'hide') wall = wall.filter((w) => w.id !== arg);
  if (cmd === 'clear') wall = [];
  broadcast();
}

// ---------- HTTP ----------
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (url.pathname === '/config') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify({ needCode: !!ACCESS_CODE, needHost: !!HOST_CODE })); }
  if (url.pathname === '/photo' && req.method === 'POST') {
    if (ACCESS_CODE && !same(req.headers['x-access-code'] || '', ACCESS_CODE)) { res.writeHead(403); return res.end(); }
    if (!/^image\/jpeg$/.test(req.headers['content-type'] || '')) { res.writeHead(415); return res.end(); }
    const chunks = []; let size = 0;
    req.on('data', (d) => { size += d.length; if (size > 6e6) { res.writeHead(413); res.end(); req.destroy(); } else chunks.push(d); });
    req.on('end', () => {
      if (res.writableEnded) return;
      const buf = Buffer.concat(chunks);
      if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) { res.writeHead(415); return res.end(); }
      const id = crypto.randomBytes(12).toString('hex');
      photos.set(id, buf);
      while (photos.size > 40) photos.delete(photos.keys().next().value);
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id }));
    });
    return;
  }
  const m = url.pathname.match(/^\/photo\/([a-f0-9]{24})$/);
  if (m) {
    const b = photos.get(m[1]);
    if (!b) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' }); return res.end(b);
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end(fs.readFileSync(PAGE));
  }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found');
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  if (ACCESS_CODE && !same(q.get('code') || '', ACCESS_CODE)) { ws.close(4001, 'code'); return; }
  const c = { id: crypto.randomBytes(8).toString('hex'), role: q.get('role') === 'lounge' ? 'lounge' : 'phone', host: false, p: {} };
  if (c.role === 'lounge' && (!HOST_CODE || same(q.get('host') || '', HOST_CODE))) c.host = true;
  clients.set(ws, c);
  send(ws, stateFor(c));
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.t === 'p') onPresence(c, msg.p);
    else if (msg.t === 'host') onHost(c, String(msg.cmd || ''), msg.arg);
  });
  ws.on('close', () => clients.delete(ws));
});

setInterval(() => { tick(); broadcast(); }, 1000);
// keep-alive pings so idle proxies don't drop sockets
setInterval(() => { for (const ws of wss.clients) try { ws.ping(); } catch {} }, 25000);

server.listen(PORT, () => console.log(`Deep Sea Derby on :${PORT}${ACCESS_CODE ? ' (access code on)' : ''}${HOST_CODE ? ' (host code on)' : ' (presenter controls open)'}`));
