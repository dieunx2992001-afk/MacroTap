// RemoteView - may chu ket noi (signaling server)
// Chi giup hai may tim thay nhau. Hinh anh va lenh dieu khien di thang giua
// hai may qua WebRTC (co ma hoa DTLS/SRTP), khong di qua may chu nay.
//
// Bien moi truong:
//   PORT               cong lang nghe (mac dinh 8080; Render/Railway tu dat)
//   CF_TURN_KEY_ID     } TURN mien phi cua Cloudflare (1.000 GB/thang)
//   CF_TURN_API_TOKEN  } -> de dung khac mang, 4G <-> Wi-Fi
//   TURN_URL, TURN_USER, TURN_PASS   (neu tu dung coturn thay cho Cloudflare)

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

// Thong tin TURN cua Cloudflare het han sau 24h; luu tam 12h roi lay moi
let cfCache = { servers: null, until: 0 };
async function cloudflareTurn() {
  const keyId = process.env.CF_TURN_KEY_ID, token = process.env.CF_TURN_API_TOKEN;
  if (!keyId || !token) return null;
  if (cfCache.servers && cfCache.until > Date.now()) return cfCache.servers;
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const list = Array.isArray(j.iceServers) ? j.iceServers : [j.iceServers];
    cfCache = { servers: list.filter(Boolean), until: Date.now() + 12 * 3600 * 1000 };
    return cfCache.servers;
  } catch (e) {
    console.error('Khong lay duoc TURN Cloudflare:', e.message);
    return cfCache.servers; // dung tam ban cu neu con
  }
}

async function iceServers() {
  const list = [...STUN];
  const cf = await cloudflareTurn();
  if (cf) list.push(...cf);
  if (process.env.TURN_URL) {
    list.push({
      urls: process.env.TURN_URL.split(',').map((s) => s.trim()),
      username: process.env.TURN_USER || '',
      credential: process.env.TURN_PASS || '',
    });
  }
  return list;
}

function turnMode() {
  if (process.env.CF_TURN_KEY_ID && process.env.CF_TURN_API_TOKEN) return 'Cloudflare';
  if (process.env.TURN_URL) return process.env.TURN_URL;
  return null;
}

// ---------- HTTP: phuc vu trang dieu khien ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, hosts: hosts.size, turn: !!turnMode() }));
  }
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

// ---------- WebSocket: signaling ----------
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });

/** id -> { ws, password, platform, name, session } */
const hosts = new Map();
/** sid -> { hostId, viewer, accepted } */
const sessions = new Map();
/** ip -> { fails, until } chong do mat khau */
const failures = new Map();

const MAX_FAILS = 5;
const BLOCK_MS = 60 * 1000;

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function newId() {
  for (;;) {
    const id = String(crypto.randomInt(100000000, 1000000000)); // 9 chu so
    if (!hosts.has(id)) return id;
  }
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (fwd ? fwd.split(',')[0] : req.socket.remoteAddress || '').trim();
}

function isBlocked(ip) {
  const f = failures.get(ip);
  return f && f.until > Date.now();
}

function recordFail(ip) {
  const f = failures.get(ip) || { fails: 0, until: 0 };
  f.fails += 1;
  if (f.fails >= MAX_FAILS) {
    f.until = Date.now() + BLOCK_MS;
    f.fails = 0;
  }
  failures.set(ip, f);
}

function endSession(sid, reason, notifyBoth = true) {
  const s = sessions.get(sid);
  if (!s) return;
  sessions.delete(sid);
  const host = hosts.get(s.hostId);
  if (host && host.session === sid) host.session = null;
  if (notifyBoth) {
    send(s.viewer, { type: 'hangup', sid, reason });
    if (host) send(host.ws, { type: 'hangup', sid, reason });
  }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

wss.on('connection', (ws, req) => {
  ws.ip = clientIp(req);
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      // ---- may duoc dieu khien dang ky ----
      case 'register': {
        const password = String(msg.password || '');
        if (password.length < 4 || password.length > 64) {
          return send(ws, { type: 'error', code: 'bad_password', message: 'Mật khẩu phải từ 4 ký tự' });
        }
        // Giu ID cu neu con trong (giong UltraView: ID co dinh theo may)
        let id = /^\d{9}$/.test(String(msg.id || '')) ? String(msg.id) : null;
        if (id && hosts.has(id) && hosts.get(id).ws !== ws) {
          const old = hosts.get(id);
          // ket noi cu da chet thi lay lai ID
          if (old.ws.readyState !== old.ws.OPEN) hosts.delete(id);
          else id = null;
        }
        if (!id) id = newId();
        if (ws.hostId && ws.hostId !== id) hosts.delete(ws.hostId);
        ws.role = 'host';
        ws.hostId = id;
        hosts.set(id, {
          ws,
          password,
          platform: msg.platform === 'android' ? 'android' : 'windows',
          name: String(msg.name || '').slice(0, 60),
          session: (hosts.get(id) || {}).session || null,
        });
        return send(ws, { type: 'registered', id });
      }

      case 'set_password': {
        const h = ws.hostId && hosts.get(ws.hostId);
        const password = String(msg.password || '');
        if (h && h.ws === ws && password.length >= 4 && password.length <= 64) {
          h.password = password;
          send(ws, { type: 'password_set' });
        }
        return;
      }

      // ---- may di dieu khien xin ket noi ----
      case 'connect': {
        if (isBlocked(ws.ip)) {
          return send(ws, { type: 'error', code: 'blocked', message: 'Nhập sai quá nhiều lần, thử lại sau 1 phút' });
        }
        const id = String(msg.id || '').replace(/\s/g, '');
        const h = hosts.get(id);
        if (!h || h.ws.readyState !== h.ws.OPEN) {
          return send(ws, { type: 'error', code: 'not_found', message: 'Không tìm thấy máy có ID này hoặc máy đang offline' });
        }
        if (!safeEqual(h.password, msg.password || '')) {
          recordFail(ws.ip);
          return send(ws, { type: 'error', code: 'wrong_password', message: 'Sai mật khẩu' });
        }
        if (h.session && sessions.has(h.session)) {
          return send(ws, { type: 'error', code: 'busy', message: 'Máy này đang được người khác điều khiển' });
        }
        failures.delete(ws.ip);
        const sid = crypto.randomUUID();
        ws.role = 'viewer';
        ws.sid = sid;
        sessions.set(sid, { hostId: id, viewer: ws, accepted: false });
        h.session = sid;
        send(h.ws, {
          type: 'request',
          sid,
          from: String(msg.name || 'Thiết bị không tên').slice(0, 60),
          ip: ws.ip,
        });
        return send(ws, { type: 'waiting', sid, platform: h.platform, name: h.name });
      }

      // ---- may duoc dieu khien tra loi ----
      case 'accept':
      case 'reject': {
        const s = sessions.get(msg.sid);
        if (!s || s.hostId !== ws.hostId) return;
        if (msg.type === 'reject') return endSession(msg.sid, 'rejected');
        s.accepted = true;
        const h = hosts.get(s.hostId);
        const ice = await iceServers();
        if (!sessions.has(msg.sid)) return; // bi huy trong luc cho
        send(s.viewer, { type: 'accepted', sid: msg.sid, iceServers: ice, platform: h.platform });
        return send(ws, { type: 'start', sid: msg.sid, iceServers: ice });
      }

      // ---- chuyen tiep offer/answer/ice ----
      case 'signal': {
        const s = sessions.get(msg.sid);
        if (!s || !s.accepted) return;
        const h = hosts.get(s.hostId);
        if (ws === s.viewer && h) send(h.ws, { type: 'signal', sid: msg.sid, data: msg.data });
        else if (h && ws === h.ws) send(s.viewer, { type: 'signal', sid: msg.sid, data: msg.data });
        return;
      }

      case 'hangup': {
        const s = sessions.get(msg.sid);
        if (!s) return;
        const h = hosts.get(s.hostId);
        if (ws === s.viewer || (h && ws === h.ws)) endSession(msg.sid, 'hangup');
        return;
      }

      case 'ping':
        return send(ws, { type: 'pong' });
    }
  });

  ws.on('close', () => {
    if (ws.role === 'viewer' && ws.sid) endSession(ws.sid, 'viewer_left');
    if (ws.role === 'host' && ws.hostId) {
      const h = hosts.get(ws.hostId);
      if (h && h.ws === ws) {
        if (h.session) endSession(h.session, 'host_left');
        hosts.delete(ws.hostId);
      }
    }
  });
});

// Kiem tra ket noi con song (dien thoai hay mat mang ma khong bao)
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  for (const [ip, f] of failures) if (f.until < now && f.fails === 0) failures.delete(ip);
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`RemoteView server dang chay: http://localhost:${PORT}`);
  console.log(`TURN: ${turnMode() || '(chua cau hinh - khac mang/4G co the khong ket noi duoc, xem README)'}`);
});
