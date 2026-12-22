// Security regression tests. Run: node tests/security.test.js
// Spawns the app on a temp SQLite DB (synthetic data only, never production).
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
const dbFile = path.join(os.tmpdir(), 'tableflow-sec-test-' + Date.now() + '.db');
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
async function req(method, p, body, cookie, headers = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, data, cookie: setCookie ? setCookie.split(';')[0] : cookie, headers: r.headers };
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function totp(secret) {
  let bits = 0, val = 0; const bytes = [];
  for (const c of secret) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(off) & 0x7fffffff) % 1000000)).padStart(6, '0');
}

async function main() {
  const demo = (await req('GET', '/api/demo-info')).data;
  const t1 = demo.tables[0], t2 = demo.tables[1];
  check('demo seeded', demo.slug === 'spice-route-demo' && demo.tables.length === 6);
  check('permanent codes random', t1.code.length >= 6 && !/^\d+$/.test(t1.code));

  // headers
  const home = await fetch(BASE + '/');
  check('CSP header', (home.headers.get('content-security-policy') || '').includes("default-src 'self'"));
  check('nosniff + frame deny', home.headers.get('x-content-type-options') === 'nosniff' && home.headers.get('x-frame-options') === 'DENY');

  // demo logins grandfathered
  const owner = await req('POST', '/api/owner/login', { mobile: '9000000001', password: 'demo123' });
  check('demo owner login (grandfathered weak pw)', owner.status === 200);
  const kitchen = await req('POST', '/api/kitchen/login', { username: 'demokitchen', password: 'kitchen123' });
  check('demo kitchen login', kitchen.status === 200);

  // password policy
  check('weak owner password rejected', (await req('POST', '/api/owner/register', { restaurantName: 'Weak', ownerName: 'W', mobile: '9111111111', password: 'abc123' })).status === 400);
  check('common password rejected', (await req('POST', '/api/owner/register', { restaurantName: 'Weak2', ownerName: 'W', mobile: '9111111112', password: 'Password123' })).status === 400);
  // mass assignment on register
  const regB = await req('POST', '/api/owner/register', { restaurantName: 'Bistro B', ownerName: 'Bee', mobile: '9222222222', password: 'Bistro@2026x', status: 'active', monthlyPrice: 1, isAdmin: true, role: 'superadmin' });
  check('register strong pw ok', regB.status === 200, JSON.stringify(regB.data));
  const meB = await req('GET', '/api/me', null, regB.cookie);
  check('mass-assignment ignored (inactive, default price, owner role)', meB.data.role === 'owner' && meB.data.restaurant.active === false && meB.data.restaurant.monthly_price !== 1);

  // superadmin setup policy + create
  check('weak superadmin pw rejected', (await req('POST', '/api/superadmin/setup', { username: 'boss', password: 'admin123', bootstrapSecret: 'test-bootstrap-secret-at-least-32-chars-long' })).status === 400);
  const [supA, supB] = await Promise.all([
    req('POST', '/api/superadmin/setup', { username: 'boss', password: 'Vault@2026secure', bootstrapSecret: 'test-bootstrap-secret-at-least-32-chars-long' }),
    req('POST', '/api/superadmin/setup', { username: 'boss2', password: 'Vault@2026secure', bootstrapSecret: 'test-bootstrap-secret-at-least-32-chars-long' }),
  ]);
  check('concurrent superadmin setup: exactly one wins', [supA.status, supB.status].sort().join() === '200,409', supA.status + '/' + supB.status);
  const sup = supA.status === 200 ? supA : supB;
  check('superadmin setup once only', (await req('POST', '/api/superadmin/setup', { username: 'boss2', password: 'Vault@2026secure', bootstrapSecret: 'test-bootstrap-secret-at-least-32-chars-long' })).status === 409);

  // RBAC matrix
  check('unauth owner menu 401', (await req('GET', '/api/owner/menu')).status === 401);
  check('kitchen cannot owner menu', (await req('GET', '/api/owner/menu', null, kitchen.cookie)).status === 401);
  check('kitchen cannot superadmin list', (await req('GET', '/api/superadmin/restaurants', null, kitchen.cookie)).status === 401);
  check('owner cannot superadmin list', (await req('GET', '/api/superadmin/restaurants', null, owner.cookie)).status === 401);
  check('owner B kitchen orders empty (isolation)', ((await req('GET', '/api/kitchen/orders', null, regB.cookie)).data.orders || []).length === 0);
  check('security events super only', (await req('GET', '/api/superadmin/security-events', null, owner.cookie)).status === 401);
  const events = await req('GET', '/api/superadmin/security-events', null, sup.cookie);
  check('security events readable by super', events.status === 200 && events.data.events.length > 0);
  check('no secrets in audit log', !JSON.stringify(events.data).includes('demo123') && !JSON.stringify(events.data).includes('Boss@2026'));

  // menu + price tamper + idempotency
  const pointer = (await req('GET', `/api/menu/spice-route-demo/${t1.code}`)).data;
  const menu = (await req('GET', pointer.menuUrl)).data;
  const bc = menu.items.find((i) => i.name === 'Butter Chicken');
  // Snapshot stock is availability-capped; exact stock lives in owner menu.
  const stockBefore = (await req('GET', '/api/owner/menu', null, owner.cookie)).data.items.find((i) => i.id === bc.id).stock;
  const orderBody = { slug: 'spice-route-demo', code: t1.code, deviceId: 'test-dev', idempotencyKey: 'test-key-123456', note: "x'; DROP TABLE orders;-- <script>alert(1)</script>", items: [{ itemId: bc.id, qty: 2, price: 1 }], total: 1, restaurantId: 999 };
  const o1 = await req('POST', '/api/order', orderBody);
  check('order placed, server price', o1.status === 200 && o1.data.total === bc.price * 2, JSON.stringify(o1.data));
  const o2 = await req('POST', '/api/order', orderBody);
  check('idempotent duplicate = same order', o2.data.orderId === o1.data.orderId && o2.data.duplicate === true);
  const ownerMenu = (await req('GET', '/api/owner/menu', null, owner.cookie)).data;
  check('stock decremented once', ownerMenu.items.find((i) => i.id === bc.id).stock === stockBefore - 2);
  check('order status needs token', (await req('GET', '/api/order-status/' + o1.data.orderId)).status === 403);
  check('order status with token', (await req('GET', `/api/order-status/${o1.data.orderId}?t=${o1.data.statusToken}`)).status === 200);
  check('injection note stored as text, orders intact', (await req('GET', '/api/kitchen/orders', null, kitchen.cookie)).data.orders.some((o) => o.id === o1.data.orderId));

  // status transitions
  check('invalid transition Placed->Served rejected', (await req('POST', '/api/kitchen/order-status', { orderId: o1.data.orderId, status: 'Served' }, kitchen.cookie)).status === 409);
  check('confirm ok', (await req('POST', '/api/kitchen/order-status', { orderId: o1.data.orderId, status: 'Confirmed' }, kitchen.cookie)).status === 200);
  check('other restaurant cannot touch order', (await req('POST', '/api/kitchen/order-status', { orderId: o1.data.orderId, status: 'Preparing' }, regB.cookie)).status === 404);

  // upload validation
  const fakePng = 'data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
  check('fake png (script payload) rejected', (await req('POST', '/api/owner/menu/save', { name: 'Evil', price: 10, photoUrl: fakePng }, owner.cookie)).status === 400);
  check('svg data url rejected', (await req('POST', '/api/owner/menu/save', { name: 'Evil2', price: 10, photoUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }, owner.cookie)).status === 400);
  const realPng = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
  check('real png accepted', (await req('POST', '/api/owner/menu/save', { name: 'Test Dish', price: 111, stock: 5, photoUrl: realPng, restaurantId: 999, monthlyPrice: 1 }, owner.cookie)).status === 200);

  // QR regeneration
  const tables = (await req('GET', '/api/owner/tables', null, owner.cookie)).data.tables;
  const tbl2 = tables.find((t) => t.label === 'Table 2');
  check('other owner cannot regenerate QR', (await req('POST', '/api/owner/tables/regenerate', { id: tbl2.id }, regB.cookie)).status === 404);
  const regen = await req('POST', '/api/owner/tables/regenerate', { id: tbl2.id }, owner.cookie);
  check('QR regenerated', regen.status === 200 && regen.data.code && regen.data.code !== t2.code);
  check('old QR code dead', (await req('GET', `/api/menu/spice-route-demo/${t2.code}`)).status === 404);
  check('new QR code works', (await req('GET', `/api/menu/spice-route-demo/${regen.data.code}`)).status === 200);

  // MFA owner B enroll + login gate + recovery + disable
  const setup = await req('POST', '/api/mfa/setup', {}, regB.cookie);
  check('MFA setup returns secret+qr', setup.status === 200 && !!setup.data.secret && !!setup.data.qr);
  check('MFA verify wrong code rejected', (await req('POST', '/api/mfa/verify', { code: '000000' }, regB.cookie)).status === 400);
  const verify = await req('POST', '/api/mfa/verify', { code: totp(setup.data.secret) }, regB.cookie);
  check('MFA enabled + recovery codes', verify.status === 200 && verify.data.recoveryCodes.length === 8);
  const noCode = await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x' });
  check('login without MFA code blocked', noCode.status === 401 && noCode.data.mfaRequired === true);
  check('login with MFA code ok', (await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x', mfaCode: totp(setup.data.secret) })).status === 200);
  check('login with recovery code ok', (await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x', mfaCode: verify.data.recoveryCodes[0] })).status === 200);
  check('recovery code single-use', (await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x', mfaCode: verify.data.recoveryCodes[0] })).status === 401);
  const relogin = await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x', mfaCode: totp(setup.data.secret) });
  check('MFA disable with pw+code', (await req('POST', '/api/mfa/disable', { password: 'Bistro@2026x', code: totp(setup.data.secret) }, relogin.cookie)).status === 200);
  check('login after MFA disable ok', (await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x' })).status === 200);

  // session revocation on logout + password change
  const sess = await req('POST', '/api/kitchen/login', { username: 'demokitchen', password: 'kitchen123' });
  check('session works before logout', (await req('GET', '/api/me', null, sess.cookie)).data.role === 'kitchen');
  await req('POST', '/api/logout', {}, sess.cookie);
  check('old cookie revoked after logout', (await req('GET', '/api/me', null, sess.cookie)).data.role === null);
  const owner2 = await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x' });
  check('weak new password rejected', (await req('POST', '/api/change-password', { currentPassword: 'Bistro@2026x', newPassword: 'abc123' }, owner2.cookie)).status === 400);
  check('password change ok', (await req('POST', '/api/change-password', { currentPassword: 'Bistro@2026x', newPassword: 'Bistro@2027y' }, owner2.cookie)).status === 200);
  check('session revoked after pw change', (await req('GET', '/api/me', null, owner2.cookie)).data.role === null);
  check('old password dead', (await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2026x' })).status === 401);
  check('new password works', (await req('POST', '/api/owner/login', { mobile: '9222222222', password: 'Bistro@2027y' })).status === 200);

  check('duplicate cart item rejected', (await req('POST', '/api/order', { slug: 'spice-route-demo', code: t1.code, deviceId: 'd3', items: [{ itemId: bc.id, qty: 1 }, { itemId: bc.id, qty: 1 }] })).status === 400);
  check('fractional qty rejected', (await req('POST', '/api/order', { slug: 'spice-route-demo', code: t1.code, deviceId: 'd3', items: [{ itemId: bc.id, qty: 1.5 }] })).status === 400);
  // kitchen suspend revokes live session + blocks login
  const kUsers = (await req('GET', '/api/owner/kitchen-users', null, owner.cookie)).data.users;
  const demoK = kUsers.find((u) => u.username === 'demokitchen');
  const kSess = await req('POST', '/api/kitchen/login', { username: 'demokitchen', password: 'kitchen123' });
  await req('POST', '/api/owner/kitchen-users/toggle', { id: demoK.id }, owner.cookie);
  check('suspended kitchen session dies immediately', (await req('GET', '/api/me', null, kSess.cookie)).data.role === null);
  check('suspended kitchen cannot login', (await req('POST', '/api/kitchen/login', { username: 'demokitchen', password: 'kitchen123' })).status === 403);
  await req('POST', '/api/owner/kitchen-users/toggle', { id: demoK.id }, owner.cookie);
  check('reactivated kitchen can login', (await req('POST', '/api/kitchen/login', { username: 'demokitchen', password: 'kitchen123' })).status === 200);
  // CSRF / cross-origin, injection login, body size, pagination
  check('cross-origin POST blocked', (await req('POST', '/api/order', orderBody, null, { Origin: 'https://evil.example' })).status === 403);
  check('SQLi login rejected', (await req('POST', '/api/owner/login', { mobile: "' OR 1=1 --", password: 'x' })).status === 401);
  const big = await fetch(BASE + '/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: 'x', code: 'y', items: [{ itemId: 1, qty: 1 }], note: 'a'.repeat(1300000) }) });
  check('oversized body 413', big.status === 413);
  const page = await req('GET', '/api/owner/orders?limit=1&offset=0', null, owner.cookie);
  check('pagination limit respected', page.data.orders.length <= 1);
  check('path traversal blocked', !(await (await fetch(BASE + '/..%2fserver.js')).text()).includes('SESSION_SECRET'));
  check('suspended restaurant ordering blocked', await (async () => {
    const list = (await req('GET', '/api/superadmin/restaurants', null, sup.cookie)).data.restaurants;
    const demoR = list.find((r) => r.slug === 'spice-route-demo');
    await req('POST', '/api/superadmin/restaurant/update', { id: demoR.id, status: 'inactive' }, sup.cookie);
    const blocked = await req('POST', '/api/order', { slug: 'spice-route-demo', code: t1.code, deviceId: 'd2', idempotencyKey: 'test-key-suspended-1', items: [{ itemId: bc.id, qty: 1 }] });
    await req('POST', '/api/superadmin/restaurant/update', { id: demoR.id, status: 'active' }, sup.cookie);
    return blocked.status === 403;
  })());

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail ? 1 : 0;
}

const child = spawn('node', ['server.js'], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, PORT: String(PORT), SQLITE_PATH: dbFile, SESSION_SECRET: 'test-secret-not-production', DATABASE_URL: '', SUPERADMIN_BOOTSTRAP_SECRET: 'test-bootstrap-secret-at-least-32-chars-long' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
(async () => {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/demo-info'); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  let code = 1;
  try { code = await main(); } catch (e) { console.error(e); }
  child.kill(); try { fs.unlinkSync(dbFile); } catch {}
  process.exit(code);
})();
