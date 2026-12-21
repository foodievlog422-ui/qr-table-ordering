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
if (!SESSION_SECRET) {
  // Never fall back to a known/guessable secret: use a random per-process one.
  // (Sessions reset on restart until SESSION_SECRET is set in the host env.)
  if (IS_PROD) console.error('WARNING: SESSION_SECRET env var is not set. Set it in Vercel before sharing links.');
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
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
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
  const test = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return safeEqual(hash, test);
}
function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 7 * 24 * 3600 * 1000 })).toString('base64url');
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
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: https:; connect-src 'self'; font-src 'self'; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 3_000_000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}
async function loginGuard(key) {
  const rows = await query(`SELECT * FROM ${S}login_attempts WHERE key=$1`, [key]);
  if (rows[0] && rows[0].locked_until && new Date(rows[0].locked_until) > new Date()) {
    return 'Too many wrong attempts. Try again after 10 minutes.';
  }
  return null;
}
async function loginFailed(key) {
  const rows = await query(`SELECT * FROM ${S}login_attempts WHERE key=$1`, [key]);
  const count = (rows[0] ? Number(rows[0].count) : 0) + 1;
  const locked = count >= 5 ? new Date(Date.now() + 10 * 60 * 1000).toISOString() : null;
  if (rows[0]) await query(`UPDATE ${S}login_attempts SET count=$1, locked_until=$2 WHERE key=$3`, [count, locked, key]);
  else await query(`INSERT INTO ${S}login_attempts (key,count,locked_until) VALUES ($1,$2,$3)`, [key, count, locked]);
}
async function loginOk(key) { await query(`DELETE FROM ${S}login_attempts WHERE key=$1`, [key]); }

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
async function ordersWithItems(restaurantId, activeOnly) {
  const orders = await query(
    `SELECT * FROM ${S}orders WHERE restaurant_id=$1 ${activeOnly ? "AND status NOT IN ('Served','Rejected')" : ''} ORDER BY id DESC LIMIT 200`,
    [restaurantId]);
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const items = await query(`SELECT * FROM ${S}order_items WHERE order_id IN (${ids.map((_, i) => '$' + (i + 1)).join(',')})`, ids);
  return orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.id) }));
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
  const existing = await query(`SELECT id FROM ${S}restaurants WHERE slug=$1`, ['spice-route-demo']);
  if (existing[0]) return;
  await tx(async (q) => {
    const r = await q(
      `INSERT INTO ${S}restaurants (slug,name,owner_name,mobile,password_hash,monthly_price,status,paid_until,is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,'active',$7,1) RETURNING id`,
      ['spice-route-demo', 'Spice Route (Demo)', 'Demo Owner', '9000000001', hashPassword('demo123'), 499, addMonths(todayIST(), 12)]);
    const rid = r[0].id;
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
  const body = method === 'POST' ? await readBody(req) : {};
  const auth = readToken(req);
  const needRole = (...roles) => {
    if (!auth || !roles.includes(auth.role)) { sendJson(res, 401, { error: 'Login required' }); return false; }
    return true;
  };

  /* ---- public / customer ---- */
  if (p === '/api/demo-info' && method === 'GET') {
    const r = (await query(`SELECT * FROM ${S}restaurants WHERE slug='spice-route-demo'`))[0];
    if (!r) return sendJson(res, 404, { error: 'No demo' });
    const tables = await query(`SELECT label,code FROM ${S}dining_tables WHERE restaurant_id=$1 ORDER BY id`, [r.id]);
    return sendJson(res, 200, { slug: r.slug, name: r.name, tables });
  }
  let m = p.match(/^\/api\/menu\/([^/]+)\/([^/]+)$/);
  if (m && method === 'GET') {
    const r = (await query(`SELECT * FROM ${S}restaurants WHERE slug=$1`, [decodeURIComponent(m[1])]))[0];
    if (!r) return sendJson(res, 404, { error: 'Restaurant not found' });
    const t = (await query(`SELECT * FROM ${S}dining_tables WHERE restaurant_id=$1 AND code=$2`, [r.id, decodeURIComponent(m[2])]))[0];
    if (!t) return sendJson(res, 404, { error: 'Table not found. Please scan the QR code on your table again.' });
    const items = await query(`SELECT id,name,price,photo_url,stock,category,veg FROM ${S}menu_items WHERE restaurant_id=$1 AND is_active=1 ORDER BY category,name`, [r.id]);
    return sendJson(res, 200, {
      restaurant: { name: r.name, slug: r.slug }, table: { label: t.label, code: t.code },
      open: effectiveActive(r), items,
    });
  }
  if (p === '/api/order' && method === 'POST') {
    const { slug, code, items, note, deviceId } = body;
    if (!Array.isArray(items) || !items.length) return sendJson(res, 400, { error: 'Cart is empty' });
    try {
      const result = await tx(async (q) => {
        const r = (await q(`SELECT * FROM ${S}restaurants WHERE slug=$1`, [slug]))[0];
        if (!r) throw { code: 404, msg: 'Restaurant not found' };
        if (!effectiveActive(r)) throw { code: 403, msg: 'Sorry, online ordering is paused for this restaurant right now. Please ask our staff.' };
        const t = (await q(`SELECT * FROM ${S}dining_tables WHERE restaurant_id=$1 AND code=$2`, [r.id, code]))[0];
        if (!t) throw { code: 404, msg: 'Table not found' };
        // rate limit: max 5 orders per table+device in 10 minutes
        const recent = await q(
          `SELECT COUNT(*) AS c FROM ${S}orders WHERE table_id=$1 AND device_id=$2 AND created_at > $3`,
          [t.id, String(deviceId || ''), new Date(Date.now() - 10 * 60 * 1000).toISOString()]);
        if (Number(recent[0].c) >= 5) throw { code: 429, msg: 'Too many orders in a short time. Please wait a few minutes or ask our staff.' };
        let total = 0;
        const lines = [];
        for (const it of items) {
          const qty = Math.max(1, Math.min(20, parseInt(it.qty) || 1));
          const rows = mode === 'postgres'
            ? await q(`SELECT * FROM ${S}menu_items WHERE id=$1 AND restaurant_id=$2 AND is_active=1 FOR UPDATE`, [it.itemId, r.id])
            : await q(`SELECT * FROM ${S}menu_items WHERE id=$1 AND restaurant_id=$2 AND is_active=1`, [it.itemId, r.id]);
          const item = rows[0];
          if (!item) throw { code: 400, msg: 'One item is no longer available' };
          if (Number(item.stock) < qty) throw { code: 409, msg: `${item.name} is sold out` };
          await q(`UPDATE ${S}menu_items SET stock=stock-$1 WHERE id=$2`, [qty, item.id]);
          total += Number(item.price) * qty; // server calculates totals
          lines.push({ itemId: item.id, name: item.name, price: Number(item.price), qty });
        }
        const o = await q(
          `INSERT INTO ${S}orders (restaurant_id,table_id,table_label,status,note,total,device_id,created_at,updated_at)
           VALUES ($1,$2,$3,'Placed',$4,$5,$6,$7,$7) RETURNING id`,
          [r.id, t.id, t.label, String(note || '').slice(0, 300), total, String(deviceId || ''), new Date().toISOString()]);
        for (const l of lines) {
          await q(`INSERT INTO ${S}order_items (order_id,item_id,name,price,qty) VALUES ($1,$2,$3,$4,$5)`,
            [o[0].id, l.itemId, l.name, l.price, l.qty]);
        }
        return { orderId: o[0].id, total, tableLabel: t.label, statusToken: orderStatusToken(o[0].id) };
      });
      return sendJson(res, 200, result);
    } catch (e) {
      if (e && e.msg) return sendJson(res, e.code || 400, { error: e.msg });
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
    const items = await query(`SELECT name,price,qty FROM ${S}order_items WHERE order_id=$1`, [o.id]);
    return sendJson(res, 200, { id: o.id, status: o.status, total: o.total, tableLabel: o.table_label, rejectReason: o.reject_reason, restaurant: o.restaurant_name, items, createdAt: o.created_at });
  }

  /* ---- owner register / login ---- */
  if (p === '/api/owner/register' && method === 'POST') {
    const { restaurantName, ownerName, mobile, password } = body;
    if (String(restaurantName || '').length > 80 || String(ownerName || '').length > 60 || String(password || '').length > 200) {
      return sendJson(res, 400, { error: 'Name or password is too long' });
    }
    if (!restaurantName || !ownerName || !/^\d{10}$/.test(String(mobile || '')) || String(password || '').length < 6) {
      return sendJson(res, 400, { error: 'Fill restaurant name, your name, 10-digit mobile and a password of 6+ characters.' });
    }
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
    setSession(res, { role: 'owner', restaurantId: r[0].id });
    return sendJson(res, 200, { ok: true, slug, note: 'Account created. Your restaurant stays inactive until the system owner activates your subscription.' });
  }
  if (p === '/api/owner/login' && method === 'POST') {
    const key = 'owner:' + body.mobile;
    const locked = await loginGuard(key); if (locked) return sendJson(res, 429, { error: locked });
    const r = (await query(`SELECT * FROM ${S}restaurants WHERE mobile=$1`, [body.mobile]))[0];
    if (!r || !verifyPassword(body.password || '', r.password_hash)) { await loginFailed(key); return sendJson(res, 401, { error: 'Wrong mobile number or password' }); }
    await loginOk(key);
    setSession(res, { role: 'owner', restaurantId: r.id });
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/kitchen/login' && method === 'POST') {
    const key = 'kitchen:' + body.username;
    const locked = await loginGuard(key); if (locked) return sendJson(res, 429, { error: locked });
    const u = (await query(`SELECT * FROM ${S}kitchen_users WHERE username=$1`, [body.username]))[0];
    if (!u || !verifyPassword(body.password || '', u.password_hash)) { await loginFailed(key); return sendJson(res, 401, { error: 'Wrong username or password' }); }
    await loginOk(key);
    setSession(res, { role: 'kitchen', restaurantId: u.restaurant_id, username: u.username });
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/logout' && method === 'POST') {
    res.setHeader('Set-Cookie', `qr_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${IS_PROD ? '; Secure' : ''}`);
    return sendJson(res, 200, { ok: true });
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
      if (!name || !(parseInt(price) > 0)) return sendJson(res, 400, { error: 'Item name and price are required' });
      if (String(name).length > 120 || String(category || '').length > 60) return sendJson(res, 400, { error: 'Item name or category is too long' });
      if (photoUrl && String(photoUrl).length > 800000) return sendJson(res, 400, { error: 'Photo is too large' });
      if (photoUrl && !/^(\/img\/|data:image\/(png|jpeg|jpg|webp|gif);base64,|https:\/\/)/.test(String(photoUrl))) {
        return sendJson(res, 400, { error: 'Photo must be an uploaded image or an https image link' });
      }
      if (id) {
        await query(`UPDATE ${S}menu_items SET name=$1,price=$2,photo_url=$3,stock=$4,category=$5,veg=$6 WHERE id=$7 AND restaurant_id=$8`,
          [name, parseInt(price), photoUrl || '', Math.max(0, parseInt(stock) || 0), category || 'Main Course', veg ? 1 : 0, id, rid]);
      } else {
        await query(`INSERT INTO ${S}menu_items (restaurant_id,name,price,photo_url,stock,category,veg) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [rid, name, parseInt(price), photoUrl || '', Math.max(0, parseInt(stock) || 0), category || 'Main Course', veg ? 1 : 0]);
      }
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/owner/menu/delete' && method === 'POST') {
      await query(`DELETE FROM ${S}menu_items WHERE id=$1 AND restaurant_id=$2`, [body.id, rid]);
      return sendJson(res, 200, { ok: true });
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
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/owner/orders' && method === 'GET') {
      return sendJson(res, 200, { orders: await ordersWithItems(rid, false) });
    }
    if (p === '/api/owner/kitchen-users' && method === 'GET') {
      return sendJson(res, 200, { users: await query(`SELECT id,username,created_at FROM ${S}kitchen_users WHERE restaurant_id=$1 ORDER BY id`, [rid]) });
    }
    if (p === '/api/owner/kitchen-users/save' && method === 'POST') {
      const { id, username, password } = body;
      if (id) {
        if (String(password || '').length < 6) return sendJson(res, 400, { error: 'Password must be 6+ characters' });
        await query(`UPDATE ${S}kitchen_users SET password_hash=$1 WHERE id=$2 AND restaurant_id=$3`, [hashPassword(password), id, rid]);
      } else {
        if (!username || String(username).length > 40 || String(password || '').length < 6 || String(password).length > 200) return sendJson(res, 400, { error: 'Username and password (6+) required' });
        const dup = await query(`SELECT id FROM ${S}kitchen_users WHERE username=$1`, [username]);
        if (dup[0]) return sendJson(res, 409, { error: 'This kitchen username is already taken. Choose another.' });
        await query(`INSERT INTO ${S}kitchen_users (restaurant_id,username,password_hash) VALUES ($1,$2,$3)`, [rid, username, hashPassword(password)]);
      }
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/owner/kitchen-users/delete' && method === 'POST') {
      await query(`DELETE FROM ${S}kitchen_users WHERE id=$1 AND restaurant_id=$2`, [body.id, rid]);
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
    if (p === '/api/kitchen/order-status' && method === 'POST') {
      const { orderId, status, reason } = body;
      const allowed = ['Confirmed', 'Preparing', 'Ready', 'Served', 'Rejected'];
      if (!allowed.includes(status)) return sendJson(res, 400, { error: 'Bad status' });
      try {
        await tx(async (q) => {
          const o = (await q(`SELECT * FROM ${S}orders WHERE id=$1 AND restaurant_id=$2`, [orderId, rid]))[0];
          if (!o) throw { code: 404, msg: 'Order not found' };
          if (status === 'Rejected' && o.status !== 'Rejected') {
            const items = await q(`SELECT * FROM ${S}order_items WHERE order_id=$1`, [orderId]);
            for (const i of items) {
              if (i.item_id) await q(`UPDATE ${S}menu_items SET stock=stock+$1 WHERE id=$2`, [i.qty, i.item_id]);
            }
          }
          await q(`UPDATE ${S}orders SET status=$1, reject_reason=$2, updated_at=$3 WHERE id=$4`,
            [status, status === 'Rejected' ? String(reason || 'Not available').slice(0, 200) : o.reject_reason, new Date().toISOString(), orderId]);
        });
        return sendJson(res, 200, { ok: true });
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
    return sendJson(res, 200, { setupNeeded: !rows[0], loggedIn: !!(auth && auth.role === 'superadmin') });
  }
  if (p === '/api/superadmin/setup' && method === 'POST') {
    const rows = await query(`SELECT id FROM ${S}super_admins LIMIT 1`);
    if (rows[0]) return sendJson(res, 409, { error: 'Super admin account already exists. Please log in.' });
    if (!body.username || String(body.password || '').length < 8) return sendJson(res, 400, { error: 'Username and password (8+ characters) required' });
    await query(`INSERT INTO ${S}super_admins (username,password_hash) VALUES ($1,$2)`, [body.username, hashPassword(body.password)]);
    setSession(res, { role: 'superadmin', username: body.username });
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/superadmin/login' && method === 'POST') {
    const key = 'super:' + body.username;
    const locked = await loginGuard(key); if (locked) return sendJson(res, 429, { error: locked });
    const u = (await query(`SELECT * FROM ${S}super_admins WHERE username=$1`, [body.username]))[0];
    if (!u || !verifyPassword(body.password || '', u.password_hash)) { await loginFailed(key); return sendJson(res, 401, { error: 'Wrong username or password' }); }
    await loginOk(key);
    setSession(res, { role: 'superadmin', username: u.username });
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
        const { password_hash, ...safe } = r;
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
      if (!(price >= 0)) return sendJson(res, 400, { error: 'Bad price' });
      await setSetting('default_price', price);
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/superadmin/restaurant/update' && method === 'POST') {
      const { id, monthlyPrice, paidUntil, status } = body;
      const r = (await query(`SELECT * FROM ${S}restaurants WHERE id=$1`, [id]))[0];
      if (!r) return sendJson(res, 404, { error: 'Not found' });
      await query(`UPDATE ${S}restaurants SET monthly_price=$1, paid_until=$2, status=$3 WHERE id=$4`,
        [monthlyPrice != null ? parseInt(monthlyPrice) : r.monthly_price,
         paidUntil !== undefined ? (paidUntil || null) : r.paid_until,
         status ? (status === 'active' ? 'active' : 'inactive') : r.status, id]);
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
      await query(`DELETE FROM ${S}restaurants WHERE id=$1`, [body.id]);
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

/* ---------------- static + routing ---------------- */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
const server = http.createServer(async (req, res) => {
  try {
    securityHeaders(res);
    await ensureInit();
    const url = new URL(req.url, 'http://localhost');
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
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: 'Server error' });
  }
});

if (require.main === module) {
  ensureInit().then(() => server.listen(PORT, () => console.log(`QR ordering app on http://localhost:${PORT} (db: ${mode})`)));
}
module.exports = server;
