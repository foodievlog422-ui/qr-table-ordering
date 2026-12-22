// Audit-fix regression tests (2026-12-22 PDF findings). Run: node tests/audit-fixes.test.js
// Synthetic local SQLite only. Two server instances: one WITHOUT the
// bootstrap secret (setup must be disabled), one WITH it.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SECRET = 'test-bootstrap-secret-at-least-32-chars-long';
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
function startServer(port, extraEnv) {
  const dbFile = path.join(os.tmpdir(), `tableflow-audit-test-${port}-${Date.now()}.db`);
  const child = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), SQLITE_PATH: dbFile, SESSION_SECRET: 'test-secret-not-production', DATABASE_URL: '', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  return { child, dbFile, base: `http://127.0.0.1:${port}` };
}
async function waitUp(base) {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + '/api/demo-info'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start: ' + base);
}
function reqFactory(base) {
  return async (method, p, body, cookie) => {
    const r = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => ({}));
    const setCookie = r.headers.get('set-cookie');
    return { status: r.status, data, cookie: setCookie ? setCookie.split(';')[0] : cookie };
  };
}

async function main() {
  /* ---- Instance A: no bootstrap secret configured ---- */
  const A = startServer(3461, { SUPERADMIN_BOOTSTRAP_SECRET: '' });
  try {
    await waitUp(A.base);
    const req = reqFactory(A.base);
    const st = await req('GET', '/api/superadmin/status');
    check('A: setupNeeded but bootstrap not configured', st.data.setupNeeded === true && st.data.bootstrapConfigured === false, JSON.stringify(st.data));
    const noSecret = await req('POST', '/api/superadmin/setup', { username: 'attacker', password: 'Vault@2026secure' });
    check('A: unauthenticated setup disabled (503)', noSecret.status === 503, noSecret.status + ' ' + JSON.stringify(noSecret.data));
    const anySecret = await req('POST', '/api/superadmin/setup', { username: 'attacker', password: 'Vault@2026secure', bootstrapSecret: 'whatever-whatever-whatever-whatever' });
    check('A: setup still disabled with any secret (503)', anySecret.status === 503, String(anySecret.status));
    const st2 = await req('GET', '/api/superadmin/status');
    check('A: still no admin created', st2.data.setupNeeded === true);
  } finally { A.child.kill(); try { fs.unlinkSync(A.dbFile); } catch {} }

  /* ---- Instance B: bootstrap secret configured ---- */
  const B = startServer(3462, { SUPERADMIN_BOOTSTRAP_SECRET: SECRET });
  try {
    await waitUp(B.base);
    const req = reqFactory(B.base);
    const demo = (await req('GET', '/api/demo-info')).data;
    const t1 = demo.tables[0];

    // Finding 1: bootstrap gate
    check('B: setup without secret rejected 403',
      (await req('POST', '/api/superadmin/setup', { username: 'boss', password: 'Vault@2026secure' })).status === 403);
    check('B: setup with wrong secret rejected 403',
      (await req('POST', '/api/superadmin/setup', { username: 'boss', password: 'Vault@2026secure', bootstrapSecret: 'wrong-secret-wrong-secret-wrong-12' })).status === 403);
    check('B: weak password still rejected with secret',
      (await req('POST', '/api/superadmin/setup', { username: 'boss', password: 'admin123', bootstrapSecret: SECRET })).status === 400);
    const sup = await req('POST', '/api/superadmin/setup', { username: 'boss', password: 'Vault@2026secure', bootstrapSecret: SECRET });
    check('B: setup with correct secret succeeds', sup.status === 200, JSON.stringify(sup.data));

    // Exactly ONE superadmin ever (owner rule)
    check('B: second setup WITH valid secret refused 409',
      (await req('POST', '/api/superadmin/setup', { username: 'boss2', password: 'Vault@2026secure', bootstrapSecret: SECRET })).status === 409);
    check('B: second setup WITHOUT secret refused 409',
      (await req('POST', '/api/superadmin/setup', { username: 'boss2', password: 'Vault@2026secure' })).status === 409);
    const stB = await req('GET', '/api/superadmin/status');
    check('B: setup screen no longer offered', stB.data.setupNeeded === false);
    const supLogin = await req('POST', '/api/superadmin/login', { username: 'boss', password: 'Vault@2026secure' });
    check('B: existing superadmin login works', supLogin.status === 200);
    check('B: second admin cannot login (never created)',
      (await req('POST', '/api/superadmin/login', { username: 'boss2', password: 'Vault@2026secure' })).status === 401);
    // Role escalation attempts
    const esc = await req('POST', '/api/owner/register', { restaurantName: 'Esc', ownerName: 'E', mobile: '9333333333', password: 'Escalate@2026x', role: 'superadmin', isAdmin: true });
    const escMe = await req('GET', '/api/me', null, esc.cookie);
    check('B: owner register cannot escalate to superadmin', escMe.data.role === 'owner', JSON.stringify(escMe.data));
    check('B: escalated owner cannot list superadmin restaurants',
      (await req('GET', '/api/superadmin/restaurants', null, esc.cookie)).status === 401);
    const kitchen = await req('POST', '/api/kitchen/login', { username: 'demokitchen', password: 'kitchen123' });
    check('B: kitchen cannot setup superadmin',
      (await req('POST', '/api/superadmin/setup', { username: 'k', password: 'Vault@2026secure', bootstrapSecret: SECRET }, kitchen.cookie)).status === 409);
    const events = await req('GET', '/api/superadmin/security-events', null, sup.cookie);
    const evText = JSON.stringify(events.data);
    check('B: setup attempts audit-logged, secret never logged',
      evText.includes('superadmin_setup_denied') && !evText.includes(SECRET));

    // Finding 2: mandatory idempotency + concurrency
    const owner = await req('POST', '/api/owner/login', { mobile: '9000000001', password: 'demo123' });
    const menu = (await req('GET', '/api/owner/menu', null, owner.cookie)).data.items;
    const naan = menu.find((i) => i.name === 'Garlic Naan');
    const stockBefore = Number(naan.stock);
    const orderBase = { slug: 'spice-route-demo', code: t1.code, deviceId: 'audit-dev', items: [{ itemId: naan.id, qty: 2 }] };
    check('order without idempotency key rejected 400',
      (await req('POST', '/api/order', orderBase)).status === 400);
    check('order with invalid idempotency key rejected 400',
      (await req('POST', '/api/order', { ...orderBase, idempotencyKey: 'x!' })).status === 400);
    check('order with non-string idempotency key rejected 400',
      (await req('POST', '/api/order', { ...orderBase, idempotencyKey: 12345678 })).status === 400);
    const concBody = { ...orderBase, idempotencyKey: 'audit-concurrent-key-1' };
    const results = await Promise.all(Array.from({ length: 5 }, () => req('POST', '/api/order', concBody)));
    const ids = new Set(results.map((r) => r.data.orderId));
    check('5 concurrent identical orders: all 200, one order id',
      results.every((r) => r.status === 200) && ids.size === 1,
      results.map((r) => r.status + ':' + r.data.orderId).join(','));
    const menuAfter = (await req('GET', '/api/owner/menu', null, owner.cookie)).data.items;
    const stockAfter = Number(menuAfter.find((i) => i.id === naan.id).stock);
    check('stock deducted exactly once (qty 2)', stockAfter === stockBefore - 2, `${stockBefore} -> ${stockAfter}`);

    // Finding 3: strict menu price (create + edit)
    const badPrices = ['199abc', '199.50', 199.5, -5, '-5', 0, '0', 100001, '100001', '', '₹199', '1e3', null, true, NaN];
    let allRejected = true;
    for (const bad of badPrices) {
      const r = await req('POST', '/api/owner/menu/save', { name: 'Bad Price Dish', price: bad, stock: 5, category: 'Starters', veg: true, photoUrl: '' }, owner.cookie);
      if (r.status !== 400) { allRejected = false; console.log('  accepted bad price:', JSON.stringify(bad), r.status); }
    }
    check('create: all malformed prices rejected 400', allRejected);
    const badEdit = await req('POST', '/api/owner/menu/save', { id: naan.id, name: naan.name, price: '59.99', stock: 50, category: naan.category, veg: true, photoUrl: '/img/naan.svg' }, owner.cookie);
    check('edit: fractional price rejected 400 with clear error', badEdit.status === 400 && /Price/.test(badEdit.data.error || ''), JSON.stringify(badEdit.data));
    const goodStr = await req('POST', '/api/owner/menu/save', { name: 'Good Price Dish', price: '199', stock: 5, category: 'Starters', veg: true, photoUrl: '' }, owner.cookie);
    check('create: digits-only string price accepted', goodStr.status === 200, JSON.stringify(goodStr.data));
    const goodNum = await req('POST', '/api/owner/menu/save', { name: 'Good Price Dish 2', price: 249, stock: 5, category: 'Starters', veg: true, photoUrl: '' }, owner.cookie);
    check('create: integer price accepted', goodNum.status === 200);
    const menuFinal = (await req('GET', '/api/owner/menu', null, owner.cookie)).data.items;
    check('no bad-price dish was saved', !menuFinal.some((i) => i.name === 'Bad Price Dish'));
    check('naan price unchanged after rejected edit', Number(menuFinal.find((i) => i.id === naan.id).price) === Number(naan.price));
  } finally { B.child.kill(); try { fs.unlinkSync(B.dbFile); } catch {} }

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail ? 1 : 0;
}
main().then((code) => process.exit(code)).catch((e) => { console.error(e); process.exit(1); });
