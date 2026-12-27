// check-bridge.js
const http = require('http');
const mc = require('minecraft-protocol');

const PORT = process.env.PORT || 8765;
const SERVERS = { hypixel: 'mc.hypixel.net', donut: 'donutsmp.net' };

function decodeJwtPayload(token) {
  try {
    const p = token.split('.');
    if (p.length < 2) return null;
    const b = p[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b + '='.repeat((4 - (b.length % 4)) % 4);
    return JSON.parse(Buffer.from(pad, 'base64').toString('utf8'));
  } catch { return null; }
}

function profileFromToken(token) {
  const c = decodeJwtPayload(token);
  if (!c) throw new Error('invalid jwt');
  const uuid = (c.profiles && c.profiles.mc) || c.sub;
  const name = (Array.isArray(c.pfd) && c.pfd[0] && c.pfd[0].name) || c.name;
  if (!uuid || !name) throw new Error('missing uuid/name');
  return { id: String(uuid).replace(/-/g, ''), name };
}

function textOf(x) {
  if (!x) return '';
  if (typeof x === 'string') return x;
  let o = x.text || '';
  if (Array.isArray(x.extra)) o += x.extra.map(textOf).join('');
  return o;
}

function parseReason(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') {
    try { return textOf(JSON.parse(raw)).trim(); } catch { return raw.trim(); }
  }
  return textOf(raw).trim();
}

function joinServer(host, token, profile, ms = 12000) {
  return new Promise((resolve) => {
    let done = false, client;
    const fin = (status, reason) => {
      if (done) return;
      done = true;
      try { client && client.end(); } catch {}
      resolve({ status, reason });
    };

    try {
      // auth: 'microsoft' + session = uses supplied JWT directly, no OAuth refresh
      client = mc.createClient({
        host,
        port: 25565,
        username: profile.name,
        auth: 'microsoft',
        version: '1.20.4',
        hideErrors: true,
        session: {
          accessToken: token,
          clientToken: '00000000-0000-0000-0000-000000000000',
          selectedProfile: { id: profile.id, name: profile.name },
        },
        profilesFolder: '/tmp/.minecraft-profiles',
      });
    } catch (e) {
      return resolve({ status: 'ERROR', reason: e.message });
    }

    client.on('login', () => fin('UNBANNED', 'joined'));
    client.on('kick_disconnect', (p) => fin('BANNED', parseReason(p.reason) || 'kicked'));
    client.on('disconnect', (p) => fin('BANNED', parseReason(p.reason) || 'disconnected'));
    client.on('error', (e) => fin('ERROR', String(e.message || e)));
    client.on('end', (r) => fin('BANNED', String(r || 'closed')));
    setTimeout(() => fin('TIMEOUT', 'timed out'), ms);
  });
}

async function checkBoth(token) {
  const profile = profileFromToken(token);
  const [hypixel, donut] = await Promise.all([
    joinServer(SERVERS.hypixel, token, profile),
    joinServer(SERVERS.donut, token, profile),
  ]);
  const unbanned = hypixel.status === 'UNBANNED' && donut.status === 'UNBANNED';
  return { profile, hypixel, donut, unbanned };
}

http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.end();

  if (req.method === 'GET' && req.url === '/') return res.end('XYZ check bridge running');

  if (req.method === 'POST' && req.url === '/check') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const { token } = JSON.parse(body || '{}');
        if (!token) throw new Error('no token');
        const result = await checkBoth(token);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(result));
      } catch (e) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  res.statusCode = 404;
  res.end('not found');
}).listen(PORT, () => console.log('bridge on', PORT));
