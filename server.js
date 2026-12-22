// QR Table-Ordering SaaS — single Node app.
// Local: `npm start`. Vercel: api/index.js delegates to this http server.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { query, tx, initDb, mode } = require('./db');

const S = 'qrord.';
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
let SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  // Fail safely in production: no insecure fallback. Local dev gets a random
  // per-process secret (sessions reset on restart).
  if (IS_PROD) throw new Error('SESSION_SECRET env var missing or too short (min 32 chars). Refusing to start in production.');
  SESSION_SECRET = crypto.randomBytes(32).toString('hex');
}

/* ---------------- helpers ---------------- */
const nowIST = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
const todayIST = () => nowIST().toISOString().slice(0, 10);
function addMonths(dateStr, months) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  return salt + ':' + hash;
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(String(pw), salt, 64, SCRYPT).toString('hex');
  return safeEqual(hash, test);
}
// scrypt (memory-hard KDF) with explicit cost params: N=16384, r=8, p=1, 64-byte key,
// 16-byte random salt per password. Comparable class to bcrypt/Argon2id for this scale;
// no extra native dependency needed.
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const COMMON_PW = ['password','password123','12345678','123456789','qwerty123','admin123','demo123','kitchen123','restaurant','tableflow','india123','welcome123','letmein123','abc12345'];
// Strong policy for NEW passwords only (existing/demo accounts grandfathered).
function passwordProblem(pw, minLen, contextWords = []) {
  const p = String(pw || '');
  if (p.length < minLen) return `Password kam se kam ${minLen} characters ka rakho.`;
  if (p.length > 200) return 'Password bahut lamba hai.';
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/\d/.test(p)) return 'Password me chhota letter, bada letter aur number — teeno rakho (jaise Table@2026x).';
  if (COMMON_PW.includes(p.toLowerCase())) return 'Ye password bahut common hai, kuch alag rakho.';
  for (const w of contextWords) {
    const word = String(w || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (word.length >= 4 && p.toLowerCase().includes(word)) return 'Password me apna naam/mobile/restaurant ka naam mat rakho.';
  }
  return null;
}
/* ---- TOTP MFA (RFC 6238, SHA-1, 30s, 6 digits) ---- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  let bits = 0, val = 0; const out = [];
  for (const c of String(str).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    val = (val << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpCode(secret, atMs = Date.now()) {
  const counter = Math.floor(atMs / 30000);
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(off) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
function totpVerify(secret, code) {
  if (!secret || !/^\d{6}$/.test(String(code || ''))) return false;
  for (const drift of [-1, 0, 1]) if (safeEqual(totpCode(secret, Date.now() + drift * 30000), String(code))) return true;
  return false;
}
const sha256 = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
/* Strict whole-rupee price validation (audit 2026-12-22): parseInt silently
   accepted "199abc" and truncated "199.50". Prices are integer rupees, so
   accept only a whole number 1..100000 — as a JSON integer or a digits-only
   string. Rejects trailing characters, fractions, negatives, zero,
   out-of-range, non-finite and non-numeric types. Returns null if invalid. */
function strictPrice(value) {
  let n = null;
  if (typeof value === 'number' && Number.isInteger(value)) n = value;
  else if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) n = Number(value.trim());
  if (n === null || !Number.isFinite(n) || n < 1 || n > 100000) return null;
  return n;
}
/* First-superadmin bootstrap secret (audit 2026-12-22, HIGH): setup is
   fail-closed. It only works while no superadmin exists AND the caller
   presents SUPERADMIN_BOOTSTRAP_SECRET from server env (min 32 chars).
   Compared via hashes in constant time; never logged. Once an admin
   exists, setup is permanently disabled regardless of the secret. */
const BOOTSTRAP_MIN_LEN = 32;
function bootstrapConfigured() {
  const s = process.env.SUPERADMIN_BOOTSTRAP_SECRET;
  return typeof s === 'string' && s.length >= BOOTSTRAP_MIN_LEN;
}
function bootstrapSecretOk(provided) {
  if (!bootstrapConfigured() || typeof provided !== 'string' || !provided) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(process.env.SUPERADMIN_BOOTSTRAP_SECRET).digest();
  return crypto.timingSafeEqual(a, b);
}
const SESSION_ABSOLUTE_MS = 7 * 24 * 3600 * 1000; // hard expiry
const SESSION_IDLE_MS = 12 * 3600 * 1000;          // inactivity timeout
function signToken(payload) {
  const now = Date.now();
  const body = Buffer.from(JSON.stringify({ ...payload, iat: payload.iat || now, seen: now, exp: (payload.iat || now) + SESSION_ABSOLUTE_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function readToken(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)qr_session=([^;]+)/);
  if (!m) return null;
  const [body, sig] = decodeURIComponent(m[1]).split('.');
  if (!body || !sig) return null;
  const expect = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (!safeEqual(sig, expect)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (p.exp < Date.now()) return null;
    if (p.seen && Date.now() - p.seen > SESSION_IDLE_MS) return null; // idle timeout
    return p;
  } catch { return null; }
}
function setSession(res, payload) {
  res.setHeader('Set-Cookie', `qr_session=${encodeURIComponent(signToken(payload))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}${IS_PROD ? '; Secure' : ''}`);
}
function orderStatusToken(orderId) {
  return crypto.createHmac('sha256', SESSION_SECRET).update('order-status:' + orderId).digest('base64url');
}
function randomCode(len = 8) {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}
function slugify(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'restaurant';
}
function effectiveActive(r) {
  if (!r || r.status !== 'active') return false;
  if (r.paid_until && String(r.paid_until).slice(0, 10) < todayIST()) return false; // auto-expiry
  return true;
}
function publicOrigin(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return `${proto}://${req.headers.host}`;
}
function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: https:; connect-src 'self'; font-src 'self'; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
function sendJson(res, code, obj, cacheControl = 'no-store', extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl, ...extraHeaders });
  res.end(body);
}
const MAX_BODY = 1_200_000; // photo data-URLs are the largest legit payload
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '', tooBig = false;
    req.on('data', (c) => { if (data.length <= MAX_BODY) data += c; if (data.length > MAX_BODY) tooBig = true; });
    req.on('end', () => {
      if (tooBig) return reject({ code: 413, msg: 'Request too large' });
      try { resolve(JSON.parse(data || '{}')); } catch { reject({ code: 400, msg: 'Invalid request' }); }
    });
    req.on('error', () => reject({ code: tooBig ? 413 : 400, msg: tooBig ? 'Request too large' : 'Invalid request' }));
  });
}
async function loginGuard(key) {
  const rows = await query(`SELECT * FROM ${S}login_attempts WHERE key=$1`, [key]);
  if (rows[0] && rows[0].locked_until && new Date(rows[0].locked_until) > new Date()) {
    return 'Too many wrong attempts. Try again after 2 minutes.';
  }
  return null;
}
async function loginFailed(key) {
  const rows = await query(`SELECT * FROM ${S}login_attempts WHERE key=$1`, [key]);
  const count = (rows[0] ? Number(rows[0].count) : 0) + 1;
  // Progressive cap: lock only this account+IP pair for 2 minutes (an attacker
  // cannot lock the real owner out from a different network).
  const locked = count >= 5 ? new Date(Date.now() + 2 * 60 * 1000).toISOString() : null;
  if (rows[0]) await query(`UPDATE ${S}login_attempts SET count=$1, locked_until=$2 WHERE key=$3`, [count, locked, key]);
  else await query(`INSERT INTO ${S}login_attempts (key,count,locked_until) VALUES ($1,$2,$3)`, [key, count, locked]);
}
async function loginOk(key) { await query(`DELETE FROM ${S}login_attempts WHERE key=$1`, [key]); }

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (fwd || req.socket.remoteAddress || '').slice(0, 64);
}
// Structured security audit log. Never pass passwords/tokens/secrets in detail.
async function logEvent(req, event, auth, detail = '', restaurantId = null) {
  try {
    await query(`INSERT INTO ${S}security_events (event,actor_role,actor_id,restaurant_id,detail,ip) VALUES ($1,$2,$3,$4,$5,$6)`,
      [event, auth?.role || '', String(auth?.username || auth?.restaurantId || ''), restaurantId ?? auth?.restaurantId ?? null,
       String(detail).replace(/(password|token|secret|authorization)[^\s]*/gi, '$1=[redacted]').slice(0, 300), clientIp(req)]);
  } catch { /* logging must never break the request */ }
}
// DB-backed fixed-window rate limit (survives serverless instances).
async function rateLimit(key, limit, windowSec) {
  // Single atomic upsert (was SELECT + INSERT/UPDATE = 2 sequential round trips
  // on every request, including every customer menu load). Same window/count
  // semantics: first hit in a window counts 1, window resets after windowSec.
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowSec * 1000).toISOString();
  const rows = await query(
    `INSERT INTO ${S}rate_limits (key,window_start,count) VALUES ($1,$2,1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ${S}rate_limits.window_start < $3 THEN 1 ELSE ${S}rate_limits.count + 1 END,
       window_start = CASE WHEN ${S}rate_limits.window_start < $3 THEN $2 ELSE ${S}rate_limits.window_start END
     RETURNING count`,
    [key, now.toISOString(), cutoff]);
  return Number(rows[0].count) <= limit;
}
// Verify token_version against DB so logout/password-change revokes old sessions.
async function resolveAuth(req, res) {
  const auth = readToken(req);
  if (!auth) return null;
  try {
    let row = null;
    if (auth.role === 'superadmin') row = (await query(`SELECT token_version FROM ${S}super_admins WHERE username=$1`, [auth.username]))[0];
    else if (auth.role === 'owner') row = (await query(`SELECT token_version FROM ${S}restaurants WHERE id=$1`, [auth.restaurantId]))[0];
    else if (auth.role === 'kitchen') row = auth.userId
      ? (await query(`SELECT token_version,is_active FROM ${S}kitchen_users WHERE id=$1`, [auth.userId]))[0]
      : (await query(`SELECT token_version,is_active FROM ${S}kitchen_users WHERE username=$1`, [auth.username]))[0];
    if (!row || Number(row.token_version || 0) !== Number(auth.tv || 0)) return null;
    if (auth.role === 'kitchen' && row.is_active !== undefined && !Number(row.is_active)) return null;
  } catch { return null; }
  // Sliding idle window: refresh cookie at most hourly.
  if (res && auth.seen && Date.now() - auth.seen > 3600 * 1000) setSession(res, auth);
  return auth;
}
async function bumpTokenVersion(auth) {
  if (!auth) return;
  if (auth.role === 'superadmin') await query(`UPDATE ${S}super_admins SET token_version=token_version+1 WHERE username=$1`, [auth.username]);
  else if (auth.role === 'owner') await query(`UPDATE ${S}restaurants SET token_version=token_version+1 WHERE id=$1`, [auth.restaurantId]);
  else if (auth.role === 'kitchen') await query(`UPDATE ${S}kitchen_users SET token_version=token_version+1 WHERE username=$1`, [auth.username]);
}
// MFA check at login: returns null if OK, else error object to send.
async function mfaGate(req, account, body, label) {
  if (!account || !Number(account.mfa_enabled)) return null;
  const code = String(body.mfaCode || '').trim();
  if (!code) return { code: 401, body: { error: 'Authenticator app ka 6-digit code dalo.', mfaRequired: true } };
  if (totpVerify(account.mfa_secret, code)) return null;
  // recovery code (single use)
  let codes = [];
  try { codes = JSON.parse(account.mfa_recovery || '[]'); } catch {}
  const idx = codes.indexOf(sha256(code.toUpperCase()));
  if (idx >= 0) {
    codes.splice(idx, 1);
    const table = label === 'superadmin' ? 'super_admins' : label === 'owner' ? 'restaurants' : 'kitchen_users';
    await query(`UPDATE ${S}${table} SET mfa_recovery=$1 WHERE id=$2`, [JSON.stringify(codes), account.id]);
    await logEvent(req, 'mfa_recovery_used', { role: label, username: account.username || '' }, '', account.restaurant_id || account.id || null);
    return null;
  }
  await logEvent(req, 'mfa_failed', { role: label, username: account.username || '' }, '', account.restaurant_id || null);
  return { code: 401, body: { error: 'MFA code galat hai.', mfaRequired: true } };
}

async function getSetting(key, fallback) {
  const rows = await query(`SELECT value FROM ${S}settings WHERE key=$1`, [key]);
  return rows[0] ? rows[0].value : fallback;
}
async function setSetting(key, value) {
  const rows = await query(`SELECT key FROM ${S}settings WHERE key=$1`, [key]);
  if (rows[0]) await query(`UPDATE ${S}settings SET value=$1 WHERE key=$2`, [String(value), key]);
  else await query(`INSERT INTO ${S}settings (key,value) VALUES ($1,$2)`, [key, String(value)]);
}
async function uniqueTableCode(q) {
  for (let i = 0; i < 20; i++) {
    const code = randomCode(8);
    const rows = await q(`SELECT id FROM ${S}dining_tables WHERE code=$1`, [code]);
    if (!rows[0]) return code;
  }
  return randomCode(12);
}
async function ordersWithItems(restaurantId, activeOnly, limit = 100, offset = 0) {
  const lim = Math.max(1, Math.min(200, parseInt(limit) || 100));
  const off = Math.max(0, parseInt(offset) || 0);
  const orders = await query(
    `SELECT * FROM ${S}orders WHERE restaurant_id=$1 ${activeOnly ? "AND status NOT IN ('Served','Rejected')" : ''} ORDER BY id DESC LIMIT $2 OFFSET $3`,
    [restaurantId, lim, off]);
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const items = await query(`SELECT * FROM ${S}order_items WHERE order_id IN (${ids.map((_, i) => '$' + (i + 1)).join(',')})`, ids);
  return orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.id) }));
}

/* ---- published static menu snapshot ----
   Vercel free tier has no writable CDN bucket to upload files to, so the
   equivalent: every owner menu change publishes a versioned JSON snapshot
   (stored once in DB); it is served at an immutable versioned URL with
   year-long CDN cache headers, so browsing is served from Vercel's edge /
   the service worker without touching the function or DB. A tiny pointer
   endpoint (table label, open state, current version) is CDN-cached for
   15s + stale-while-revalidate. */
const BUNDLED_WEBP = new Set(['paneer-tikka','butter-chicken','biryani','dosa','dal','noodles','naan','coffee','lassi','gulab-jamun']);
function snapshotPhoto(item) {
  const p = String(item.photo_url || '');
  if (p.startsWith('data:image/')) {
    // Keep big data-URLs out of the menu JSON: serve via immutable CDN-cached
    // photo URL (hash changes when the photo changes).
    return `/api/menu-photo/${item.id}/${sha256(p).slice(0, 16)}`;
  }
  const m = p.match(/^\/img\/([a-z0-9-]+)\.svg$/i);
  if (m && BUNDLED_WEBP.has(m[1])) return `/img/${m[1]}.webp`;
  return p;
}
async function publishMenu(rid, q = query) {
  const r = (await q(`SELECT id,slug,name,status,paid_until,menu_version FROM ${S}restaurants WHERE id=$1`, [rid]))[0];
  if (!r) return null;
  const items = await q(
    `SELECT id,name,price,photo_url,stock,category,veg FROM ${S}menu_items WHERE restaurant_id=$1 AND is_active=1 ORDER BY category,name`, [rid]);
  const version = Number(r.menu_version || 0) + 1;
  const snap = {
    version,
    restaurant: { name: r.name, slug: r.slug },
    open: effectiveActive(r),
    items: items.map((i) => ({
      id: i.id, name: i.name, price: Number(i.price), photo_url: snapshotPhoto(i),
      // Exact stock changes with every order; snapshot carries availability
      // (capped count). Order placement always re-validates real stock.
      stock: Number(i.stock) > 0 ? Math.min(Number(i.stock), 20) : 0,
      category: i.category, veg: Number(i.veg),
    })),
  };
  await q(`UPDATE ${S}restaurants SET menu_version=$1, menu_snapshot=$2, menu_published_at=$3 WHERE id=$4`,
    [version, JSON.stringify(snap), new Date().toISOString(), rid]);
  return snap;
}
async function orderStatusPayload(o) {
  const items = await query(`SELECT name,price,qty FROM ${S}order_items WHERE order_id=$1`, [o.id]);
  return { id: o.id, status: o.status, total: o.total, tableLabel: o.table_label, rejectReason: o.reject_reason, restaurant: o.restaurant_name, items, createdAt: o.created_at };
}
function sseInit(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 1000\n\n');
}
const SSE_MAX_MS = 45000; // Vercel function limit safety: close, EventSource reconnects

// Validate an uploaded photo data-URL by magic bytes (declared MIME must match content).
// SVG/HTML/script payloads are rejected outright. Returns error string or null.
function photoProblem(photoUrl) {
  if (!photoUrl) return null;
  const v = String(photoUrl);
  if (v.startsWith('/img/')) return /^\/img\/[a-z0-9._-]+$/i.test(v) ? null : 'Bad photo path';
  if (v.startsWith('https://')) return v.length <= 500 ? null : 'Photo link too long';
  const m = v.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return 'Photo must be a PNG, JPG, WebP or GIF image (SVG/HTML not allowed)';
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return 'Photo file is damaged'; }
  if (buf.length > 600 * 1024) return 'Photo is too large (max 600 KB after compression)';
  const isPng = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isGif = buf.length > 6 && buf.toString('ascii', 0, 6).startsWith('GIF8');
  const isWebp = buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  const ok = { png: isPng, jpeg: isJpeg, jpg: isJpeg, gif: isGif, webp: isWebp }[m[1]];
  return ok ? null : 'Photo file type does not match its content';
}

/* ---------------- demo seed (idempotent) ---------------- */
const DEMO_ITEMS = [
  ['Paneer Tikka', 249, 'Starters', 1, '/img/paneer-tikka.svg'],
  ['Butter Chicken', 329, 'Main Course', 0, '/img/butter-chicken.svg'],
  ['Chicken Biryani', 279, 'Biryani', 0, '/img/biryani.svg'],
  ['Masala Dosa', 149, 'South Indian', 1, '/img/dosa.svg'],
  ['Dal Makhani', 219, 'Main Course', 1, '/img/dal.svg'],
  ['Veg Hakka Noodles', 179, 'Chinese', 1, '/img/noodles.svg'],
  ['Garlic Naan', 59, 'Breads', 1, '/img/naan.svg'],
  ['Cold Coffee', 129, 'Beverages', 1, '/img/coffee.svg'],
  ['Sweet Lassi', 99, 'Beverages', 1, '/img/lassi.svg'],
  ['Gulab Jamun', 89, 'Desserts', 1, '/img/gulab-jamun.svg'],
];
async function seedDemo() {
  // One query for both checks (runs on every serverless cold start).
  const existing = await query(
    `SELECT r.id, (SELECT value FROM ${S}settings WHERE key='demo_logins_disabled_v1') AS demo_disabled
     FROM ${S}restaurants r WHERE r.slug=$1`, ['spice-route-demo']);
  if (existing[0]) {
    // Production: demo restaurant stays viewable/orderable for customer demo, but
    // demo owner/kitchen logins are disabled (random password + session revocation),
    // exactly once. Existing demo orders remain in the demo restaurant only.
    if (IS_PROD && process.env.SEED_DEMO !== '1') {
      if (!existing[0].demo_disabled) {
        const rid = existing[0].id;
        await query(`UPDATE ${S}restaurants SET password_hash=$1, token_version=token_version+1 WHERE id=$2`, [hashPassword(crypto.randomBytes(24).toString('hex')), rid]);
        await query(`UPDATE ${S}kitchen_users SET password_hash=$1, token_version=token_version+1 WHERE restaurant_id=$2`, [hashPassword(crypto.randomBytes(24).toString('hex')), rid]);
        await setSetting('demo_logins_disabled_v1', new Date().toISOString());
      }
    }
    return;
  }
  if (IS_PROD && process.env.SEED_DEMO !== '1') return; // never seed default demo passwords in production
  let seededId = null;
  await tx(async (q) => {
    const r = await q(
      `INSERT INTO ${S}restaurants (slug,name,owner_name,mobile,password_hash,monthly_price,status,paid_until,is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,'active',$7,1) RETURNING id`,
      ['spice-route-demo', 'Spice Route (Demo)', 'Demo Owner', '9000000001', hashPassword('demo123'), 499, addMonths(todayIST(), 12)]);
    const rid = r[0].id;
    seededId = rid;
    await q(`INSERT INTO ${S}kitchen_users (restaurant_id,username,password_hash) VALUES ($1,$2,$3)`,
      [rid, 'demokitchen', hashPassword('kitchen123')]);
    for (const [name, price, cat, veg, photo] of DEMO_ITEMS) {
      await q(`INSERT INTO ${S}menu_items (restaurant_id,name,price,photo_url,stock,category,veg) VALUES ($1,$2,$3,$4,50,$5,$6)`,
        [rid, name, price, photo, cat, veg]);
    }
    for (let i = 1; i <= 6; i++) {
      await q(`INSERT INTO ${S}dining_tables (restaurant_id,label,code) VALUES ($1,$2,$3)`,
        [rid, 'Table ' + i, await uniqueTableCode(q)]);
    }
  });
  if (seededId) await publishMenu(seededId);
}

let initPromise = null;
function ensureInit() {
  if (!initPromise) initPromise = (async () => { await initDb(); await seedDemo(); })();
  return initPromise;
}

/* ---------------- API ---------------- */
async function api(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  let body = {};
  if (method === 'POST') {
    try { body = await readBody(req); }
    catch (e) { return sendJson(res, e.code || 400, { error: e.msg || 'Invalid request' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, { error: 'Invalid request' });
  }
  const auth = await resolveAuth(req, res);
  const needRole = (...roles) => {
    if (!auth || !roles.includes(auth.role)) {
      logEvent(req, 'permission_denied', auth, `${method} ${p}`);
      sendJson(res, 401, { error: 'Login required' }); return false;
    }
    return true;
  };

  /* ---- public / customer ---- */
  if (p === '/api/demo-info' && method === 'GET') {
    const rows = await query(
      `SELECT r.slug, r.name, t.label, t.code FROM ${S}restaurants r
       LEFT JOIN ${S}dining_tables t ON t.restaurant_id = r.id
       WHERE r.slug='spice-route-demo' ORDER BY t.id`);
    if (!rows[0]) return sendJson(res, 404, { error: 'No demo' });
    const tables = rows.filter((x) => x.code).map((x) => ({ label: x.label, code: x.code }));
    return sendJson(res, 200, { slug: rows[0].slug, name: rows[0].name, tables },
      'private, max-age=30, stale-while-revalidate=120');
  }
  let m = p.match(/^\/api\/menu\/([^/]+)\/([^/]+)$/);
  if (m && method === 'GET') {
    // Tiny pointer: table label + open state + current menu version.
    // CDN-cached (s-maxage + SWR) so steady-state browsing never reaches
    // the function/DB. One joined query on a cache miss. No rate-limit
    // write on the browse path anymore.
    const slug = decodeURIComponent(m[1]), code = decodeURIComponent(m[2]);
    const rows = await query(
      `SELECT r.id, r.slug, r.name, r.status, r.paid_until, r.menu_version, r.menu_snapshot,
              t.id AS table_id, t.label AS table_label
       FROM ${S}restaurants r
       LEFT JOIN ${S}dining_tables t ON t.restaurant_id = r.id AND t.code = $2
       WHERE r.slug = $1`, [slug, code]);
    const r = rows[0];
    if (!r) return sendJson(res, 404, { error: 'Restaurant not found' }, 'public, s-maxage=30, stale-while-revalidate=300');
    if (!r.table_id) {
      // QR-code guessing / enumeration brake (only on invalid codes)
      if (!(await rateLimit('qr-fail:' + clientIp(req), 30, 600))) await logEvent(req, 'qr_enumeration_suspected', null, 'slug=' + r.slug, r.id);
      return sendJson(res, 404, { error: 'Table not found. Please scan the QR code on your table again.' }, 'public, s-maxage=30, stale-while-revalidate=300');
    }
    let version = Number(r.menu_version || 0);
    if (!r.menu_snapshot) { const snap = await publishMenu(r.id); version = snap ? snap.version : version; }
    const etag = `"menu-ptr-${r.slug}-${code}-${version}-${r.table_label}-${effectiveActive(r) ? 1 : 0}"`;
    const cache = 'public, s-maxage=15, stale-while-revalidate=86400';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { 'Cache-Control': cache, ETag: etag }); return res.end(); }
    return sendJson(res, 200, {
      restaurant: { name: r.name, slug: r.slug },
      table: { label: r.table_label, code },
      open: effectiveActive(r),
      menuVersion: version,
      menuUrl: `/api/menu-json/${encodeURIComponent(r.slug)}/${version}.json`,
    }, cache, { ETag: etag });
  }
  m = p.match(/^\/api\/menu-json\/([^/]+)\/(\d+)\.json$/);
  if (m && method === 'GET') {
    // The published versioned menu JSON. Immutable URL + year-long CDN cache:
    // after the first fetch per version, browsing is pure CDN/SW cache.
    const slug = decodeURIComponent(m[1]), version = Number(m[2]);
    const r = (await query(`SELECT id,menu_version,menu_snapshot FROM ${S}restaurants WHERE slug=$1`, [slug]))[0];
    if (!r) return sendJson(res, 404, { error: 'Restaurant not found' }, 'public, s-maxage=30');
    let snap = r.menu_snapshot, current = Number(r.menu_version || 0);
    if (!snap) { const published = await publishMenu(r.id); snap = published ? JSON.stringify(published) : null; current = published ? published.version : current; }
    if (version !== current) {
      // Old version not in CDN cache: tell client to re-read the pointer.
      return sendJson(res, 409, { error: 'Menu updated', currentVersion: current });
    }
    const etag = `"menu-${slug}-${version}"`;
    const cache = 'public, max-age=31536000, s-maxage=31536000, immutable';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { 'Cache-Control': cache, ETag: etag }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache, ETag: etag });
    return res.end(snap);
  }
  m = p.match(/^\/api\/menu-photo\/(\d+)\/([a-f0-9]{16})$/);
  if (m && method === 'GET') {
    // Owner-uploaded photo (stored as data-URL) served as a real image at an
    // immutable hash URL, so the CDN/SW cache it and menu JSON stays small.
    const row = (await query(`SELECT photo_url FROM ${S}menu_items WHERE id=$1`, [m[1]]))[0];
    const purl = row ? String(row.photo_url || '') : '';
    const dm = purl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
    if (!dm || sha256(purl).slice(0, 16) !== m[2]) return sendJson(res, 404, { error: 'Photo not found' }, 'public, s-maxage=60');
    const buf = Buffer.from(dm[2], 'base64');
    res.writeHead(200, { 'Content-Type': dm[1], 'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable', 'Content-Length': buf.length });
    return res.end(buf);
  }
  if (p === '/api/order' && method === 'POST') {
    const { slug, code, items, note, deviceId, expectedPrices, confirmChanges } = body;
    // Idempotency key is REQUIRED (audit 2026-12-22): without it a retry or
    // double-tap could create a second order and decrement stock twice.
    const idemKey = typeof body.idempotencyKey === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(body.idempotencyKey)
      ? body.idempotencyKey : null;
    if (!idemKey) return sendJson(res, 400, { error: 'Order could not be placed safely. Please refresh the menu and try again.' });
    if (!Array.isArray(items) || !items.length || items.length > 20) return sendJson(res, 400, { error: 'Cart is empty or too large (max 20 different items)' });
    if (typeof slug !== 'string' || typeof code !== 'string' || slug.length > 60 || code.length > 40) return sendJson(res, 400, { error: 'Invalid table link' });
    if (!(await rateLimit('order-ip:' + clientIp(req), 60, 600))) return sendJson(res, 429, { error: 'Too many orders in a short time. Please wait a few minutes.' });
    try {
      const result = await tx(async (q) => {
        const r = (await q(`SELECT * FROM ${S}restaurants WHERE slug=$1`, [slug]))[0];
        if (!r) throw { code: 404, msg: 'Restaurant not found' };
        if (!effectiveActive(r)) throw { code: 403, msg: 'Sorry, online ordering is paused for this restaurant right now. Please ask our staff.' };
        const t = (await q(`SELECT * FROM ${S}dining_tables WHERE restaurant_id=$1 AND code=$2`, [r.id, code]))[0];
        if (!t) throw { code: 404, msg: 'Table not found' };
        // Idempotency: same key = same order, no double stock decrement.
        const prev = (await q(`SELECT * FROM ${S}orders WHERE restaurant_id=$1 AND idempotency_key=$2`, [r.id, idemKey]))[0];
        if (prev) return { orderId: prev.id, total: prev.total, tableLabel: prev.table_label, statusToken: orderStatusToken(prev.id), duplicate: true };
        // Layered server-side rate limits: IP (above) + restaurant + table + device.
        if (!(await rateLimit('order-rest:' + r.id, 120, 600))) throw { code: 429, msg: 'Restaurant is receiving too many orders right now. Please ask our staff.' };
        if (!(await rateLimit('order-table:' + t.id, 15, 600))) throw { code: 429, msg: 'Too many orders from this table. Please wait a few minutes.' };
        // max 5 orders per table+device in 10 minutes
        const recent = await q(
          `SELECT COUNT(*) AS c FROM ${S}orders WHERE table_id=$1 AND device_id=$2 AND created_at > $3`,
          [t.id, String(deviceId || ''), new Date(Date.now() - 10 * 60 * 1000).toISOString()]);
        if (Number(recent[0].c) >= 5) { logEvent(req, 'order_rate_limited', null, 'table=' + t.label, r.id); throw { code: 429, msg: 'Too many orders in a short time. Please wait a few minutes or ask our staff.' }; }
        let total = 0;
        const lines = [];
        const merged = new Map();
        let totalQty = 0;
        for (const it of items) {
          const itemId = Number(it && it.itemId), qtyRaw = Number(it && it.qty);
          if (!Number.isInteger(itemId) || itemId <= 0 || !Number.isInteger(qtyRaw) || qtyRaw < 1 || qtyRaw > 20) throw { code: 400, msg: 'Invalid item or quantity' };
          if (merged.has(itemId)) throw { code: 400, msg: 'Duplicate item in cart' };
          totalQty += qtyRaw;
          if (totalQty > 50) throw { code: 400, msg: 'Cart quantity too large' };
          merged.set(itemId, qtyRaw);
        }
        // Validate EVERYTHING against the DB first (never client prices).
        // If price/availability changed since the customer saw the menu,
        // stop and ask them to confirm the new reality before any stock
        // is touched or order saved.
        const fetched = [];
        const changes = [];
        for (const [mergedId, mergedQty] of merged) {
          const rows = mode === 'postgres'
            ? await q(`SELECT * FROM ${S}menu_items WHERE id=$1 AND restaurant_id=$2 AND is_active=1 FOR UPDATE`, [mergedId, r.id])
            : await q(`SELECT * FROM ${S}menu_items WHERE id=$1 AND restaurant_id=$2 AND is_active=1`, [mergedId, r.id]);
          const item = rows[0];
          if (!item) { changes.push({ type: 'unavailable', itemId: mergedId }); continue; }
          const expected = expectedPrices && typeof expectedPrices === 'object' ? Number(expectedPrices[mergedId]) : NaN;
          if (Number.isFinite(expected) && expected !== Number(item.price)) {
            changes.push({ type: 'price', itemId: item.id, name: item.name, oldPrice: expected, newPrice: Number(item.price) });
          }
          if (Number(item.stock) < mergedQty) {
            changes.push({ type: 'insufficient', itemId: item.id, name: item.name, available: Math.max(0, Number(item.stock)), requested: mergedQty });
          }
          fetched.push({ item, qty: mergedQty });
        }
        if (changes.length) {
          const blocking = changes.some((c) => c.type !== 'price');
          if (!confirmChanges || blocking) {
            throw {
              code: 409, needsConfirm: true, changes,
              msg: blocking
                ? 'Some items are no longer available in that quantity. Please update your cart.'
                : 'Prices changed since you opened the menu. Please confirm the new total.',
            };
          }
        }
        // Concurrent duplicate: menu rows were locked FOR UPDATE above, so a
        // twin request with the same key has now either committed (visible
        // here) or will hit the unique index on insert (handled below).
        // Either way stock is decremented exactly once.
        const prev2 = (await q(`SELECT * FROM ${S}orders WHERE restaurant_id=$1 AND idempotency_key=$2`, [r.id, idemKey]))[0];
        if (prev2) return { orderId: prev2.id, total: prev2.total, tableLabel: prev2.table_label, statusToken: orderStatusToken(prev2.id), duplicate: true };
        let soldOutCrossing = false;
        for (const { item, qty } of fetched) {
          await q(`UPDATE ${S}menu_items SET stock=stock-$1 WHERE id=$2`, [qty, item.id]);
          if (Number(item.stock) - qty <= 0) soldOutCrossing = true;
          total += Number(item.price) * qty; // server calculates totals
          lines.push({ itemId: item.id, name: item.name, price: Number(item.price), qty });
        }
        const o = await q(
          `INSERT INTO ${S}orders (restaurant_id,table_id,table_label,status,note,total,device_id,created_at,updated_at,idempotency_key)
           VALUES ($1,$2,$3,'Placed',$4,$5,$6,$7,$7,$8) RETURNING id`,
          [r.id, t.id, t.label, String(note || '').slice(0, 300), total, String(deviceId || '').slice(0, 80), new Date().toISOString(), idemKey]);
        for (const l of lines) {
          await q(`INSERT INTO ${S}order_items (order_id,item_id,name,price,qty) VALUES ($1,$2,$3,$4,$5)`,
            [o[0].id, l.itemId, l.name, l.price, l.qty]);
        }
        // Availability flipped to sold-out: republish menu snapshot in the
        // same transaction so browsing customers see it.
        if (soldOutCrossing) await publishMenu(r.id, q);
        return { orderId: o[0].id, total, tableLabel: t.label, statusToken: orderStatusToken(o[0].id) };
      });
      return sendJson(res, 200, result);
    } catch (e) {
      if (e && e.msg) return sendJson(res, e.code || 400, { error: e.msg, ...(e.needsConfirm ? { needsConfirm: true, changes: e.changes } : {}) });
      // Unique-index race lost: the twin request committed first and this
      // transaction (incl. stock decrement) rolled back. Return the
      // original order instead of a 500.
      const isUniqueConflict = e && (e.code === '23505' || /UNIQUE constraint failed/i.test(String(e.message || '')));
      if (isUniqueConflict) {
        try {
          const prev = (await query(
            `SELECT o.* FROM ${S}orders o JOIN ${S}restaurants r ON r.id=o.restaurant_id
             WHERE r.slug=$1 AND o.idempotency_key=$2`, [slug, idemKey]))[0];
          if (prev) return sendJson(res, 200, { orderId: prev.id, total: prev.total, tableLabel: prev.table_label, statusToken: orderStatusToken(prev.id), duplicate: true });
        } catch { /* fall through to generic error */ }
      }
      console.error(e); return sendJson(res, 500, { error: 'Could not place order. Please try again.' });
    }
  }
  m = p.match(/^\/api\/order-status\/(\d+)$/);
  if (m && method === 'GET') {
    const o = (await query(`SELECT o.*, r.name AS restaurant_name FROM ${S}orders o JOIN ${S}restaurants r ON r.id=o.restaurant_id WHERE o.id=$1`, [m[1]]))[0];
    if (!o) return sendJson(res, 404, { error: 'Order not found' });
    // Only the customer who placed it (signed token) or that restaurant's staff may view it.
    const tok = url.searchParams.get('t') || '';
    const staffOk = auth && (auth.role === 'superadmin' || auth.restaurantId === o.restaurant_id);
    if (!staffOk && !safeEqual(tok, orderStatusToken(o.id))) {
      return sendJson(res, 403, { error: 'This order link is private. Please open it from the phone that placed the order.' });
    }
    return sendJson(res, 200, await orderStatusPayload(o));
  }
  m = p.match(/^\/api\/order-events\/(\d+)$/);
  if (m && method === 'GET') {
    // Realtime push for customer order status (SSE, no polling). Server
    // checks the DB row; client only receives events. Connection closes
    // after SSE_MAX_MS or on terminal status; EventSource reconnects.
    const o = (await query(`SELECT o.*, r.name AS restaurant_name FROM ${S}orders o JOIN ${S}restaurants r ON r.id=o.restaurant_id WHERE o.id=$1`, [m[1]]))[0];
    if (!o) return sendJson(res, 404, { error: 'Order not found' });
    const tok = url.searchParams.get('t') || '';
    const staffOk = auth && (auth.role === 'superadmin' || auth.restaurantId === o.restaurant_id);
    if (!staffOk && !safeEqual(tok, orderStatusToken(o.id))) {
      return sendJson(res, 403, { error: 'This order link is private. Please open it from the phone that placed the order.' });
    }
    sseInit(res);
    let lastSig = '';
    let closed = false;
    const push = async (row) => {
      const sig = row.status + '|' + row.updated_at + '|' + (row.reject_reason || '');
      if (sig === lastSig) return;
      lastSig = sig;
      res.write(`id: ${sig}\nevent: status\ndata: ${JSON.stringify(await orderStatusPayload(row))}\n\n`);
      if (['Served', 'Rejected'].includes(row.status)) cleanup();
    };
    const timer = setInterval(async () => {
      try {
        const row = (await query(`SELECT o.*, r.name AS restaurant_name FROM ${S}orders o JOIN ${S}restaurants r ON r.id=o.restaurant_id WHERE o.id=$1`, [m[1]]))[0];
        if (row && !closed) await push(row);
      } catch {}
    }, 2000);
    const beat = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, 15000);
    const cap = setTimeout(() => cleanup(), SSE_MAX_MS);
    function cleanup() {
      if (closed) return; closed = true;
      clearInterval(timer); clearInterval(beat); clearTimeout(cap);
      try { res.end(); } catch {}
    }
    req.on('close', cleanup);
    await push(o);
    return;
  }

  /* ---- owner register / login ---- */
  if (p === '/api/owner/register' && method === 'POST') {
    if (!(await rateLimit('register:' + clientIp(req), 5, 3600))) return sendJson(res, 429, { error: 'Too many signups. Thoda ruk kar try karo.' });
    const { restaurantName, ownerName, mobile, password } = body;
    if (String(restaurantName || '').length > 80 || String(ownerName || '').length > 60 || String(password || '').length > 200) {
      return sendJson(res, 400, { error: 'Name or password is too long' });
    }
    if (!restaurantName || !ownerName || !/^\d{10}$/.test(String(mobile || ''))) {
      return sendJson(res, 400, { error: 'Fill restaurant name, your name and 10-digit mobile.' });
    }
    const pwProblem = passwordProblem(password, 10, [mobile, ownerName, restaurantName]);
    if (pwProblem) return sendJson(res, 400, { error: pwProblem });
    const dup = await query(`SELECT id FROM ${S}restaurants WHERE mobile=$1`, [mobile]);
    if (dup[0]) return sendJson(res, 409, { error: 'This mobile number already has an account. Please log in.' });
    let slug = slugify(restaurantName);
    if ((await query(`SELECT id FROM ${S}restaurants WHERE slug=$1`, [slug]))[0]) slug = slug + '-' + randomCode(4).toLowerCase();
    const price = parseInt(await getSetting('default_price', '499')) || 499;
    const r = await query(
      `INSERT INTO ${S}restaurants (slug,name,owner_name,mobile,password_hash,monthly_price,status)
       VALUES ($1,$2,$3,$4,$5,$6,'inactive') RETURNING id`,
      [slug, restaurantName, ownerName, mobile, hashPassword(password), price]);
    for (let i = 1; i <= 4; i++) {
      await query(`INSERT INTO ${S}dining_tables (restaurant_id,label,code) VALUES ($1,$2,$3)`, [r[0].id, 'Table ' + i, await uniqueTableCode(query)]);
    }
    await publishMenu(r[0].id);
    await logEvent(req, 'restaurant_registered', { role: 'owner' }, 'slug=' + slug, r[0].id);
    setSession(res, { role: 'owner', restaurantId: r[0].id, tv: 0 });
    return sendJson(res, 200, { ok: true, slug, note: 'Account created. Your restaurant stays inactive until the system owner activates your subscription.' });
  }
  if (p === '/api/owner/login' && method === 'POST') {
    if (!(await rateLimit('login-ip:' + clientIp(req), 30, 600))) return sendJson(res, 429, { error: 'Too many login attempts. Thoda ruk kar try karo.' });
    const key = 'owner:' + body.mobile + ':' + clientIp(req);
    const locked = await loginGuard(key); if (locked) { await logEvent(req, 'login_lockout', { role: 'owner' }, 'mobile ending ' + String(body.mobile || '').slice(-2)); return sendJson(res, 429, { error: locked }); }
    const r = (await query(`SELECT * FROM ${S}restaurants WHERE mobile=$1`, [body.mobile]))[0];
    if (!r || !verifyPassword(body.password || '', r.password_hash)) { await loginFailed(key); await logEvent(req, 'login_failed', { role: 'owner' }, 'mobile ending ' + String(body.mobile || '').slice(-2), r?.id); return sendJson(res, 401, { error: 'Wrong mobile number or password' }); }
    const mfa = await mfaGate(req, r, body, 'owner'); if (mfa) return sendJson(res, mfa.code, mfa.body);
    await loginOk(key);
    await logEvent(req, 'login_success', { role: 'owner' }, '', r.id);
    setSession(res, { role: 'owner', restaurantId: r.id, tv: Number(r.token_version || 0) });
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/kitchen/login' && method === 'POST') {
    if (!(await rateLimit('login-ip:' + clientIp(req), 30, 600))) return sendJson(res, 429, { error: 'Too many login attempts. Thoda ruk kar try karo.' });
    const key = 'kitchen:' + body.username + ':' + clientIp(req);
    const locked = await loginGuard(key); if (locked) { await logEvent(req, 'login_lockout', { role: 'kitchen', username: String(body.username || '').slice(0, 40) }); return sendJson(res, 429, { error: locked }); }
    const u = (await query(`SELECT * FROM ${S}kitchen_users WHERE username=$1`, [body.username]))[0];
    if (u && !Number(u.is_active)) { await logEvent(req, 'login_blocked_suspended', { role: 'kitchen', username: u.username }, '', u.restaurant_id); return sendJson(res, 403, { error: 'Ye kitchen account band hai. Owner se baat karo.' }); }
    if (!u || !verifyPassword(body.password || '', u.password_hash)) { await loginFailed(key); await logEvent(req, 'login_failed', { role: 'kitchen', username: String(body.username || '').slice(0, 40) }, '', u?.restaurant_id); return sendJson(res, 401, { error: 'Wrong username or password' }); }
    const mfa = await mfaGate(req, u, body, 'kitchen'); if (mfa) return sendJson(res, mfa.code, mfa.body);
    await loginOk(key);
    await logEvent(req, 'login_success', { role: 'kitchen', username: u.username }, '', u.restaurant_id);
    setSession(res, { role: 'kitchen', restaurantId: u.restaurant_id, username: u.username, userId: u.id, tv: Number(u.token_version || 0) });
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/logout' && method === 'POST') {
    if (auth) { await bumpTokenVersion(auth); await logEvent(req, 'logout_sessions_revoked', auth); }
    res.setHeader('Set-Cookie', `qr_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${IS_PROD ? '; Secure' : ''}`);
    return sendJson(res, 200, { ok: true });
  }
  /* ---- MFA enrollment (owner / superadmin / kitchen) ---- */
  if (p.startsWith('/api/mfa/')) {
    if (!needRole('owner', 'superadmin', 'kitchen')) return;
    const table = auth.role === 'superadmin' ? 'super_admins' : auth.role === 'owner' ? 'restaurants' : 'kitchen_users';
    const account = auth.role === 'superadmin'
      ? (await query(`SELECT * FROM ${S}super_admins WHERE username=$1`, [auth.username]))[0]
      : auth.role === 'owner'
        ? (await query(`SELECT * FROM ${S}restaurants WHERE id=$1`, [auth.restaurantId]))[0]
        : (await query(`SELECT * FROM ${S}kitchen_users WHERE username=$1`, [auth.username]))[0];
    if (!account) return sendJson(res, 401, { error: 'Login required' });
    if (p === '/api/mfa/status' && method === 'GET') return sendJson(res, 200, { enabled: !!Number(account.mfa_enabled) });
    if (p === '/api/mfa/setup' && method === 'POST') {
      if (Number(account.mfa_enabled)) return sendJson(res, 409, { error: 'MFA already on hai. Pehle band karo, phir naya setup karo.' });
      const secret = base32Encode(crypto.randomBytes(20));
      await query(`UPDATE ${S}${table} SET mfa_secret=$1, mfa_enabled=0 WHERE id=$2`, [secret, account.id]);
      const label = encodeURIComponent('Tableflow:' + (auth.username || account.mobile || 'owner'));
      const otpauth = `otpauth://totp/${label}?secret=${secret}&issuer=Tableflow&digits=6&period=30`;
      return sendJson(res, 200, { secret, otpauth, qr: await QRCode.toDataURL(otpauth, { width: 256, margin: 2 }) });
    }
    if (p === '/api/mfa/verify' && method === 'POST') {
      if (!account.mfa_secret || !totpVerify(account.mfa_secret, body.code)) return sendJson(res, 400, { error: 'Code galat hai. Authenticator app ka naya code dalo.' });
      const recovery = Array.from({ length: 8 }, () => randomCode(4) + '-' + randomCode(4));
      await query(`UPDATE ${S}${table} SET mfa_enabled=1, mfa_recovery=$1, token_version=token_version+1 WHERE id=$2`, [JSON.stringify(recovery.map((c) => sha256(c))), account.id]);
      setSession(res, { ...auth, tv: Number(account.token_version || 0) + 1 });
      await logEvent(req, 'mfa_enabled', auth);
      return sendJson(res, 200, { ok: true, recoveryCodes: recovery });
    }
    if (p === '/api/mfa/disable' && method === 'POST') {
      if (!verifyPassword(body.password || '', account.password_hash)) return sendJson(res, 401, { error: 'Password galat hai' });
      if (Number(account.mfa_enabled) && !totpVerify(account.mfa_secret, body.code)) return sendJson(res, 400, { error: 'MFA code galat hai' });
      await query(`UPDATE ${S}${table} SET mfa_secret=NULL, mfa_enabled=0, mfa_recovery=NULL, token_version=token_version+1 WHERE id=$1`, [account.id]);
      setSession(res, { ...auth, tv: Number(account.token_version || 0) + 1 });
      await logEvent(req, 'mfa_disabled', auth);
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found' });
  }
  /* ---- change own password (owner / superadmin) ---- */
  if (p === '/api/change-password' && method === 'POST') {
    if (!needRole('owner', 'superadmin')) return;
    const table = auth.role === 'superadmin' ? 'super_admins' : 'restaurants';
    const account = auth.role === 'superadmin'
      ? (await query(`SELECT * FROM ${S}super_admins WHERE username=$1`, [auth.username]))[0]
      : (await query(`SELECT * FROM ${S}restaurants WHERE id=$1`, [auth.restaurantId]))[0];
    if (!account || !verifyPassword(body.currentPassword || '', account.password_hash)) return sendJson(res, 401, { error: 'Current password galat hai' });
    const problem = passwordProblem(body.newPassword, 10, [account.mobile, account.username, account.name]);
    if (problem) return sendJson(res, 400, { error: problem });
    await query(`UPDATE ${S}${table} SET password_hash=$1, token_version=token_version+1 WHERE id=$2`, [hashPassword(body.newPassword), account.id]);
    await logEvent(req, 'password_changed_sessions_revoked', auth);
    res.setHeader('Set-Cookie', `qr_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${IS_PROD ? '; Secure' : ''}`);
    return sendJson(res, 200, { ok: true, note: 'Password badal gaya. Sab jagah se logout ho gaya hai, naya password se login karo.' });
  }
  if (p === '/api/me' && method === 'GET') {
    if (!auth) return sendJson(res, 200, { role: null });
    if (auth.role === 'superadmin') return sendJson(res, 200, { role: 'superadmin', username: auth.username });
    const r = (await query(`SELECT id,slug,name,owner_name,mobile,monthly_price,status,paid_until,is_demo FROM ${S}restaurants WHERE id=$1`, [auth.restaurantId]))[0];
    if (!r) return sendJson(res, 200, { role: null });
    return sendJson(res, 200, { role: auth.role, username: auth.username, restaurant: { ...r, active: effectiveActive(r) } });
  }

  /* ---- owner admin (own restaurant only) ---- */
  if (p.startsWith('/api/owner/') && p !== '/api/owner/register' && p !== '/api/owner/login') {
    if (!needRole('owner')) return;
    const rid = auth.restaurantId;
    if (p === '/api/owner/menu' && method === 'GET') {
      return sendJson(res, 200, { items: await query(`SELECT * FROM ${S}menu_items WHERE restaurant_id=$1 ORDER BY category,name`, [rid]) });
    }
    if (p === '/api/owner/menu/save' && method === 'POST') {
      const { id, name, price, photoUrl, stock, category, veg } = body;
      const priceRs = strictPrice(price);
      if (!name) return sendJson(res, 400, { error: 'Item name is required' });
      if (priceRs === null) return sendJson(res, 400, { error: 'Price sahi dalo — pura number rupees me, jaise 199. Decimal (199.50), letter ya ₹ sign mat dalo. Price ₹1 se ₹1,00,000 ke beech rakho.' });
      if (String(name).length > 120 || String(category || '').length > 60) return sendJson(res, 400, { error: 'Item name or category is too long' });
      if (!(await rateLimit('menu-save:' + rid, 120, 3600))) return sendJson(res, 429, { error: 'Too many changes. Thoda ruk kar try karo.' });
      const pProblem = photoProblem(photoUrl);
      if (pProblem) return sendJson(res, 400, { error: pProblem });
      if (id) {
        const before = (await query(`SELECT price,name FROM ${S}menu_items WHERE id=$1 AND restaurant_id=$2`, [id, rid]))[0];
        if (!before) return sendJson(res, 404, { error: 'Item not found' });
        await query(`UPDATE ${S}menu_items SET name=$1,price=$2,photo_url=$3,stock=$4,category=$5,veg=$6 WHERE id=$7 AND restaurant_id=$8`,
          [name, priceRs, photoUrl || '', Math.max(0, Math.min(100000, parseInt(stock) || 0)), category || 'Main Course', veg ? 1 : 0, id, rid]);
        if (Number(before.price) !== priceRs) await logEvent(req, 'menu_price_changed', auth, `${before.name}: ${before.price} -> ${priceRs}`, rid);
      } else {
        await query(`INSERT INTO ${S}menu_items (restaurant_id,name,price,photo_url,stock,category,veg) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [rid, name, priceRs, photoUrl || '', Math.max(0, Math.min(100000, parseInt(stock) || 0)), category || 'Main Course', veg ? 1 : 0]);
      }
      const snap = await publishMenu(rid); // publish new versioned menu JSON
      return sendJson(res, 200, { ok: true, menuVersion: snap ? snap.version : null });
    }
    if (p === '/api/owner/menu/delete' && method === 'POST') {
      await query(`DELETE FROM ${S}menu_items WHERE id=$1 AND restaurant_id=$2`, [body.id, rid]);
      const snap = await publishMenu(rid);
      return sendJson(res, 200, { ok: true, menuVersion: snap ? snap.version : null });
    }
    if (p === '/api/owner/tables' && method === 'GET') {
      const r = (await query(`SELECT slug FROM ${S}restaurants WHERE id=$1`, [rid]))[0];
      const tables = await query(`SELECT * FROM ${S}dining_tables WHERE restaurant_id=$1 ORDER BY id`, [rid]);
      const origin = publicOrigin(req);
      const out = [];
      for (const t of tables) {
        const link = `${origin}/t/${r.slug}/${t.code}`;
        out.push({ ...t, link, qr: await QRCode.toDataURL(link, { width: 512, margin: 2 }) });
      }
      return sendJson(res, 200, { tables: out });
    }
    if (p === '/api/owner/tables/save' && method === 'POST') {
      if (!body.label || String(body.label).length > 60) return sendJson(res, 400, { error: 'Table name required (max 60 characters)' });
      if (body.id) {
        // rename changes label only — permanent code never changes
        await query(`UPDATE ${S}dining_tables SET label=$1 WHERE id=$2 AND restaurant_id=$3`, [body.label, body.id, rid]);
      } else {
        await query(`INSERT INTO ${S}dining_tables (restaurant_id,label,code) VALUES ($1,$2,$3)`, [rid, body.label, await uniqueTableCode(query)]);
      }
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/owner/tables/delete' && method === 'POST') {
      await query(`DELETE FROM ${S}dining_tables WHERE id=$1 AND restaurant_id=$2`, [body.id, rid]);
      await logEvent(req, 'table_deleted', auth, 'tableId=' + body.id, rid);
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/owner/tables/regenerate' && method === 'POST') {
      // Revoke old QR code immediately and issue a fresh permanent code.
      const t = (await query(`SELECT * FROM ${S}dining_tables WHERE id=$1 AND restaurant_id=$2`, [body.id, rid]))[0];
      if (!t) return sendJson(res, 404, { error: 'Table not found' });
      const code = await uniqueTableCode(query);
      await query(`UPDATE ${S}dining_tables SET code=$1 WHERE id=$2 AND restaurant_id=$3`, [code, body.id, rid]);
      await logEvent(req, 'qr_code_regenerated', auth, 'table=' + t.label, rid);
      return sendJson(res, 200, { ok: true, code, note: 'Purana QR band ho gaya hai. Naya QR print karke table par lagao.' });
    }
    if (p === '/api/owner/orders' && method === 'GET') {
      return sendJson(res, 200, { orders: await ordersWithItems(rid, false, url.searchParams.get('limit'), url.searchParams.get('offset')) });
    }
    if (p === '/api/owner/kitchen-users' && method === 'GET') {
      return sendJson(res, 200, { users: await query(`SELECT id,username,is_active,created_at FROM ${S}kitchen_users WHERE restaurant_id=$1 ORDER BY id`, [rid]) });
    }
    if (p === '/api/owner/kitchen-users/save' && method === 'POST') {
      const { id, username, password } = body;
      const kProblem = passwordProblem(password, 8, [username]);
      if (kProblem) return sendJson(res, 400, { error: kProblem });
      if (id) {
        await query(`UPDATE ${S}kitchen_users SET password_hash=$1, token_version=token_version+1 WHERE id=$2 AND restaurant_id=$3`, [hashPassword(password), id, rid]);
        await logEvent(req, 'kitchen_password_reset', auth, 'kitchenUserId=' + id, rid);
      } else {
        if (!username || String(username).length > 40 || !/^[A-Za-z0-9_.-]+$/.test(String(username))) return sendJson(res, 400, { error: 'Username sirf letters, numbers, dot, dash, underscore rakho' });
        const dup = await query(`SELECT id FROM ${S}kitchen_users WHERE username=$1`, [username]);
        if (dup[0]) return sendJson(res, 409, { error: 'This kitchen username is already taken. Choose another.' });
        await query(`INSERT INTO ${S}kitchen_users (restaurant_id,username,password_hash) VALUES ($1,$2,$3)`, [rid, username, hashPassword(password)]);
        await logEvent(req, 'kitchen_login_created', auth, 'username=' + username, rid);
      }
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/owner/kitchen-users/toggle' && method === 'POST') {
      const u = (await query(`SELECT * FROM ${S}kitchen_users WHERE id=$1 AND restaurant_id=$2`, [body.id, rid]))[0];
      if (!u) return sendJson(res, 404, { error: 'Not found' });
      const next = Number(u.is_active) ? 0 : 1;
      // Suspending revokes live sessions immediately (token_version bump).
      await query(`UPDATE ${S}kitchen_users SET is_active=$1, token_version=token_version+1 WHERE id=$2 AND restaurant_id=$3`, [next, body.id, rid]);
      await logEvent(req, next ? 'kitchen_login_activated' : 'kitchen_login_suspended', auth, 'username=' + u.username, rid);
      return sendJson(res, 200, { ok: true, isActive: !!next });
    }
    if (p === '/api/owner/kitchen-users/delete' && method === 'POST') {
      await query(`DELETE FROM ${S}kitchen_users WHERE id=$1 AND restaurant_id=$2`, [body.id, rid]);
      await logEvent(req, 'kitchen_login_deleted', auth, 'kitchenUserId=' + body.id, rid);
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  /* ---- kitchen ---- */
  if (p.startsWith('/api/kitchen/') && p !== '/api/kitchen/login') {
    if (!needRole('kitchen', 'owner')) return;
    const rid = auth.restaurantId;
    if (p === '/api/kitchen/orders' && method === 'GET') {
      return sendJson(res, 200, { orders: await ordersWithItems(rid, true) });
    }
    if (p === '/api/kitchen/events' && method === 'GET') {
      // Realtime push for kitchen/owner order board (SSE, no polling).
      const all = url.searchParams.get('all') === '1' && auth.role === 'owner';
      sseInit(res);
      let lastSig = '';
      let closed = false;
      const check = async (force = false) => {
        const sigRows = await query(
          `SELECT COUNT(*) AS c, COALESCE(MAX(id),0) AS mx, COALESCE(MAX(updated_at),'') AS mu
           FROM ${S}orders WHERE restaurant_id=$1 ${all ? '' : "AND status NOT IN ('Served','Rejected')"}`, [rid]);
        const sig = `${sigRows[0].c}|${sigRows[0].mx}|${sigRows[0].mu}`;
        if (!force && sig === lastSig) return;
        lastSig = sig;
        const orders = await ordersWithItems(rid, !all);
        if (!closed) res.write(`id: ${sig}\nevent: orders\ndata: ${JSON.stringify({ orders })}\n\n`);
      };
      const timer = setInterval(() => { check().catch(() => {}); }, 2000);
      const beat = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, 15000);
      const cap = setTimeout(() => cleanup(), SSE_MAX_MS);
      function cleanup() {
        if (closed) return; closed = true;
        clearInterval(timer); clearInterval(beat); clearTimeout(cap);
        try { res.end(); } catch {}
      }
      req.on('close', cleanup);
      await check(true);
      return;
    }
    if (p === '/api/kitchen/order-status' && method === 'POST') {
      const { orderId, status, reason } = body;
      const allowed = ['Confirmed', 'Preparing', 'Ready', 'Served', 'Rejected'];
      if (!allowed.includes(status)) return sendJson(res, 400, { error: 'Bad status' });
      try {
        await tx(async (q) => {
          const o = (await q(`SELECT * FROM ${S}orders WHERE id=$1 AND restaurant_id=$2`, [orderId, rid]))[0];
          if (!o) throw { code: 404, msg: 'Order not found' };
          const transitions = { Placed: ['Confirmed', 'Rejected'], Confirmed: ['Preparing', 'Rejected'], Preparing: ['Ready'], Ready: ['Served'], Served: [], Rejected: [] };
          if (!(transitions[o.status] || []).includes(status)) throw { code: 409, msg: `Order is already ${o.status}` };
          if (status === 'Rejected' && o.status !== 'Rejected') {
            const items = await q(`SELECT * FROM ${S}order_items WHERE order_id=$1`, [orderId]);
            let backInStock = false;
            for (const i of items) {
              if (!i.item_id) continue;
              const cur = (await q(`SELECT stock FROM ${S}menu_items WHERE id=$1`, [i.item_id]))[0];
              if (cur && Number(cur.stock) <= 0) backInStock = true;
              await q(`UPDATE ${S}menu_items SET stock=stock+$1 WHERE id=$2`, [i.qty, i.item_id]);
            }
            if (backInStock) await publishMenu(rid, q);
          }
          await q(`UPDATE ${S}orders SET status=$1, reject_reason=$2, updated_at=$3 WHERE id=$4`,
            [status, status === 'Rejected' ? String(reason || 'Not available').slice(0, 200) : o.reject_reason, new Date().toISOString(), orderId]);
        });
        // Return fresh board so the acting client needs no extra fetch;
        // other kitchen screens get it via SSE push.
        return sendJson(res, 200, { ok: true, orders: await ordersWithItems(rid, true) });
      } catch (e) {
        if (e && e.msg) return sendJson(res, e.code || 400, { error: e.msg });
        console.error(e); return sendJson(res, 500, { error: 'Failed' });
      }
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  /* ---- super admin ---- */
  if (p === '/api/superadmin/status' && method === 'GET') {
    const rows = await query(`SELECT id FROM ${S}super_admins LIMIT 1`);
    return sendJson(res, 200, {
      setupNeeded: !rows[0],
      // Setup is only possible with the server-env bootstrap secret; the UI
      // uses this to show the secret field or a "setup disabled" message.
      bootstrapConfigured: bootstrapConfigured(),
      loggedIn: !!(auth && auth.role === 'superadmin'),
    });
  }
  if (p === '/api/superadmin/setup' && method === 'POST') {
    // Fail-closed bootstrap (audit HIGH): an existing admin permanently
    // disables setup; with no admin, setup still requires the one-time
    // bootstrap secret from server env. Every attempt is audit-logged
    // (never the secret itself).
    if (!(await rateLimit('superadmin-setup:' + clientIp(req), 10, 600))) {
      await logEvent(req, 'superadmin_setup_rate_limited', { role: 'superadmin', username: String(body.username || '').slice(0, 40) });
      return sendJson(res, 429, { error: 'Too many setup attempts. Thoda ruk kar try karo.' });
    }
    const existing = (await query(`SELECT id FROM ${S}super_admins LIMIT 1`))[0];
    if (existing) {
      await logEvent(req, 'superadmin_setup_denied', { role: 'superadmin', username: String(body.username || '').slice(0, 40) }, 'admin already exists');
      return sendJson(res, 409, { error: 'Super admin account already exists. Please log in.' });
    }
    if (!bootstrapConfigured()) {
      await logEvent(req, 'superadmin_setup_disabled', { role: 'superadmin', username: String(body.username || '').slice(0, 40) }, 'bootstrap secret not configured');
      return sendJson(res, 503, { error: 'Super admin setup is disabled. Server par SUPERADMIN_BOOTSTRAP_SECRET set karo (docs/SECURITY-OPERATIONS.md dekho), phir try karo.' });
    }
    if (!bootstrapSecretOk(body.bootstrapSecret)) {
      await logEvent(req, 'superadmin_setup_denied', { role: 'superadmin', username: String(body.username || '').slice(0, 40) }, 'bad bootstrap secret');
      return sendJson(res, 403, { error: 'Bootstrap secret galat hai. Setup nahi hua.' });
    }
    if (!body.username || String(body.username).length > 40) return sendJson(res, 400, { error: 'Username required' });
    const sProblem = passwordProblem(body.password, 10, [body.username]);
    if (sProblem) return sendJson(res, 400, { error: sProblem });
    try {
      // Atomic: singleton unique index guarantees only one first setup can ever win,
      // even under concurrent requests. Setup is permanently closed afterwards.
      await tx(async (q) => {
        const rows = await q(`SELECT id FROM ${S}super_admins LIMIT 1`);
        if (rows[0]) throw { code: 409, msg: 'Super admin account already exists. Please log in.' };
        await q(`INSERT INTO ${S}super_admins (username,password_hash,singleton) VALUES ($1,$2,1)`, [body.username, hashPassword(body.password)]);
      });
    } catch (e) {
      if (e && e.msg) return sendJson(res, e.code, { error: e.msg });
      return sendJson(res, 409, { error: 'Super admin account already exists. Please log in.' });
    }
    await logEvent(req, 'superadmin_created', { role: 'superadmin', username: body.username });
    setSession(res, { role: 'superadmin', username: body.username, tv: 0 });
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/superadmin/login' && method === 'POST') {
    if (!(await rateLimit('login-ip:' + clientIp(req), 30, 600))) return sendJson(res, 429, { error: 'Too many login attempts. Thoda ruk kar try karo.' });
    const key = 'super:' + body.username + ':' + clientIp(req);
    const locked = await loginGuard(key); if (locked) { await logEvent(req, 'login_lockout', { role: 'superadmin', username: String(body.username || '').slice(0, 40) }); return sendJson(res, 429, { error: locked }); }
    const u = (await query(`SELECT * FROM ${S}super_admins WHERE username=$1`, [body.username]))[0];
    if (!u || !verifyPassword(body.password || '', u.password_hash)) { await loginFailed(key); await logEvent(req, 'login_failed', { role: 'superadmin', username: String(body.username || '').slice(0, 40) }); return sendJson(res, 401, { error: 'Wrong username or password' }); }
    const mfa = await mfaGate(req, u, body, 'superadmin'); if (mfa) return sendJson(res, mfa.code, mfa.body);
    await loginOk(key);
    await logEvent(req, 'login_success', { role: 'superadmin', username: u.username });
    setSession(res, { role: 'superadmin', username: u.username, tv: Number(u.token_version || 0) });
    return sendJson(res, 200, { ok: true });
  }
  if (p.startsWith('/api/superadmin/')) {
    if (!needRole('superadmin')) return;
    if (p === '/api/superadmin/restaurants' && method === 'GET') {
      const rows = await query(`SELECT * FROM ${S}restaurants ORDER BY id`);
      const out = [];
      for (const r of rows) {
        const oc = await query(`SELECT COUNT(*) AS c, COALESCE(SUM(total),0) AS sales FROM ${S}orders WHERE restaurant_id=$1`, [r.id]);
        const pay = await query(`SELECT COALESCE(SUM(amount),0) AS collected FROM ${S}payments WHERE restaurant_id=$1`, [r.id]);
        const { password_hash, mfa_secret, mfa_recovery, ...safe } = r;
        out.push({ ...safe, active: effectiveActive(r), orderCount: Number(oc[0].c), sales: Number(oc[0].sales), collected: Number(pay[0].collected) });
      }
      return sendJson(res, 200, {
        restaurants: out,
        defaultPrice: parseInt(await getSetting('default_price', '499')) || 499,
        joinLink: publicOrigin(req) + '/join',
      });
    }
    if (p === '/api/superadmin/default-price' && method === 'POST') {
      const price = parseInt(body.price);
      if (!(price >= 0) || price > 1000000) return sendJson(res, 400, { error: 'Bad price' });
      await setSetting('default_price', price);
      await logEvent(req, 'default_price_changed', auth, 'price=' + price);
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/superadmin/restaurant/update' && method === 'POST') {
      const { id, monthlyPrice, paidUntil, status } = body;
      const r = (await query(`SELECT * FROM ${S}restaurants WHERE id=$1`, [id]))[0];
      if (!r) return sendJson(res, 404, { error: 'Not found' });
      if (monthlyPrice != null && (!(parseInt(monthlyPrice) >= 0) || parseInt(monthlyPrice) > 1000000)) return sendJson(res, 400, { error: 'Bad price' });
      if (paidUntil && !/^\d{4}-\d{2}-\d{2}$/.test(String(paidUntil))) return sendJson(res, 400, { error: 'Bad date' });
      await query(`UPDATE ${S}restaurants SET monthly_price=$1, paid_until=$2, status=$3 WHERE id=$4`,
        [monthlyPrice != null ? parseInt(monthlyPrice) : r.monthly_price,
         paidUntil !== undefined ? (paidUntil || null) : r.paid_until,
         status ? (status === 'active' ? 'active' : 'inactive') : r.status, id]);
      await logEvent(req, 'subscription_updated', auth, `restaurant=${r.slug} price=${monthlyPrice ?? r.monthly_price} status=${status || r.status}`, r.id);
      await publishMenu(r.id);
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/superadmin/restaurant/mark-paid' && method === 'POST') {
      const months = Math.max(1, Math.min(24, parseInt(body.months) || 1));
      const r = (await query(`SELECT * FROM ${S}restaurants WHERE id=$1`, [body.id]))[0];
      if (!r) return sendJson(res, 404, { error: 'Not found' });
      const base = r.paid_until && String(r.paid_until).slice(0, 10) > todayIST() ? String(r.paid_until).slice(0, 10) : todayIST();
      const until = addMonths(base, months);
      const amount = Number(r.monthly_price) * months;
      await tx(async (q) => {
        await q(`INSERT INTO ${S}payments (restaurant_id,amount,months) VALUES ($1,$2,$3)`, [r.id, amount, months]);
        await q(`UPDATE ${S}restaurants SET status='active', paid_until=$1 WHERE id=$2`, [until, r.id]);
      });
      await logEvent(req, 'subscription_mark_paid', auth, `restaurant=${r.slug} amount=${amount} months=${months}`, r.id);
      await publishMenu(body.id);
      return sendJson(res, 200, { ok: true, amount, paidUntil: until });
    }
    if (p === '/api/superadmin/restaurant/detail' && method === 'GET') {
      const id = parseInt(url.searchParams.get('id'));
      const r = (await query(`SELECT id,slug,name,owner_name,mobile,monthly_price,status,paid_until FROM ${S}restaurants WHERE id=$1`, [id]))[0];
      if (!r) return sendJson(res, 404, { error: 'Not found' });
      const items = await query(`SELECT name,price,stock,category,veg FROM ${S}menu_items WHERE restaurant_id=$1 ORDER BY category,name`, [id]);
      const tables = await query(`SELECT label,code FROM ${S}dining_tables WHERE restaurant_id=$1 ORDER BY id`, [id]);
      const orders = await ordersWithItems(id, false);
      const payments = await query(`SELECT * FROM ${S}payments WHERE restaurant_id=$1 ORDER BY id DESC`, [id]);
      return sendJson(res, 200, { restaurant: { ...r, active: effectiveActive(r) }, items, tables, orders: orders.slice(0, 50), payments });
    }
    if (p === '/api/superadmin/restaurant/delete' && method === 'POST') {
      const r = (await query(`SELECT slug FROM ${S}restaurants WHERE id=$1`, [body.id]))[0];
      await query(`DELETE FROM ${S}restaurants WHERE id=$1`, [body.id]);
      await logEvent(req, 'restaurant_deleted', auth, 'slug=' + (r?.slug || body.id));
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/superadmin/security-events' && method === 'GET') {
      const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get('limit')) || 100));
      const events = await query(`SELECT id,event,actor_role,actor_id,restaurant_id,detail,ip,created_at FROM ${S}security_events ORDER BY id DESC LIMIT $1`, [limit]);
      return sendJson(res, 200, { events });
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

/* ---------------- static + routing ---------------- */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  try {
    securityHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    // Static files must never wait on DB init (cold start). Only API needs it.
    if (url.pathname.startsWith('/api/')) await ensureInit();
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin) {
        let originHost = null;
        try { originHost = new URL(origin).host; } catch {}
        if (originHost !== req.headers.host) return sendJson(res, 403, { error: 'Cross-site request blocked' });
      }
    }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const pub = path.join(__dirname, 'public');
    let pathname = '/';
    try { pathname = decodeURIComponent(url.pathname); } catch { pathname = '/'; }
    let file = path.join(pub, pathname === '/' ? 'index.html' : pathname);
    if (!(file === pub || file.startsWith(pub + path.sep)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(pub, 'index.html'); // SPA fallback for /t/..., /owner, /kitchen, /superadmin, /join
    }
    const ext = path.extname(file);
    // index.html always revalidates (it points at versioned assets); app.js /
    // style.css are versioned via ?v= in index.html so they can cache hard;
    // dish images cache for a week. Bump ?v= in index.html on every release.
    const cache = ext === '.html' || pathname === '/sw.js' ? 'no-cache'
      : (ext === '.js' || ext === '.css') ? 'public, max-age=31536000, immutable'
      : 'public, max-age=604800, stale-while-revalidate=86400';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': cache,
      ...(pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: 'Server error' });
  }
});

// Warm DB init as soon as a serverless instance boots, in parallel with the
// first static-file response, instead of starting it on the first API call.
ensureInit().catch(() => {});
server.headersTimeout = 30000;
server.requestTimeout = 60000;
server.keepAliveTimeout = 5000;
if (require.main === module) {
  ensureInit().then(() => server.listen(PORT, () => console.log(`QR ordering app on http://localhost:${PORT} (db: ${mode})`)));
}
module.exports = server;
