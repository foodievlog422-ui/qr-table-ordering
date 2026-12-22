// Customer-side optimization tests. Run: node tests/customer-opt.test.js
// Spawns the app on a temp SQLite DB (synthetic data only, never production).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3458;
const BASE = `http://127.0.0.1:${PORT}`;
const dbFile = path.join(os.tmpdir(), 'tableflow-custopt-test-' + Date.now() + '.db');
let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
async function req(method, p, body, cookie) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, data, cookie: setCookie ? setCookie.split(';')[0] : cookie, headers: r.headers };
}
// Read SSE events until predicate matches or timeout.
async function readSse(p, cookie, predicate, timeoutMs = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const events = [];
  try {
    const r = await fetch(BASE + p, { headers: cookie ? { Cookie: cookie } : {}, signal: ctl.signal });
    if (!r.ok) return { status: r.status, events };
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const dataLine = raw.split('\n').find((l) => l.startsWith('data: '));
        if (dataLine) {
          const ev = JSON.parse(dataLine.slice(6));
          events.push(ev);
          if (predicate(ev)) { ctl.abort(); return { status: 200, events }; }
        }
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') throw e;
  } finally { clearTimeout(timer); }
  return { status: 200, events };
}

async function main() {
  const demo = (await req('GET', '/api/demo-info')).data;
  const t1 = demo.tables[0];

  // 1. Pointer + versioned menu JSON + cache headers
  const ptr = await req('GET', `/api/menu/spice-route-demo/${t1.code}`);
  check('pointer has version + menuUrl, no items', ptr.status === 200 && ptr.data.menuVersion >= 1 && /menu-json\/spice-route-demo\/\d+\.json/.test(ptr.data.menuUrl) && !ptr.data.items, JSON.stringify(ptr.data));
  check('pointer CDN cache headers', (ptr.headers.get('cache-control') || '').includes('s-maxage=15'));
  const menuRes = await fetch(BASE + ptr.data.menuUrl);
  const menu = await menuRes.json();
  check('versioned menu JSON items + version', menu.version === ptr.data.menuVersion && menu.items.length === 10);
  check('menu JSON immutable CDN cache', (menuRes.headers.get('cache-control') || '').includes('immutable'));
  check('demo photos are WebP', menu.items.every((i) => i.photo_url.endsWith('.webp')), menu.items.map((i) => i.photo_url).join(','));
  const stale = await req('GET', '/api/menu-json/spice-route-demo/999999.json');
  check('wrong menu version -> 409 with currentVersion', stale.status === 409 && stale.data.currentVersion === ptr.data.menuVersion);
  check('invalid table code 404', (await req('GET', '/api/menu/spice-route-demo/ZZZZZZZZ')).status === 404);

  // owner login + menu edit bumps version and republishes
  const owner = await req('POST', '/api/owner/login', { mobile: '9000000001', password: 'demo123' });
  const kitchen = await req('POST', '/api/kitchen/login', { username: 'demokitchen', password: 'kitchen123' });
  const naan = menu.items.find((i) => i.name === 'Garlic Naan');
  const save = await req('POST', '/api/owner/menu/save', {
    id: naan.id, name: naan.name, price: naan.price + 10, stock: 50, category: naan.category, veg: true, photoUrl: '/img/naan.svg',
  }, owner.cookie);
  check('owner menu save returns new menuVersion', save.status === 200 && save.data.menuVersion === ptr.data.menuVersion + 1, JSON.stringify(save.data));
  const ptr2 = (await req('GET', `/api/menu/spice-route-demo/${t1.code}`)).data;
  check('pointer version bumped after owner edit', ptr2.menuVersion === ptr.data.menuVersion + 1);
  const menu2 = (await req('GET', ptr2.menuUrl)).data;
  check('new price in published menu', menu2.items.find((i) => i.id === naan.id).price === naan.price + 10);

  // 7. Price change -> needsConfirm, no order, no stock change; confirm -> order at new price
  const priceBody = {
    slug: 'spice-route-demo', code: t1.code, deviceId: 'opt-dev-1', idempotencyKey: 'opt-key-price-1',
    items: [{ itemId: naan.id, qty: 1 }], expectedPrices: { [naan.id]: naan.price },
  };
  const changed = await req('POST', '/api/order', priceBody);
  check('price change asks re-confirm', changed.status === 409 && changed.data.needsConfirm === true &&
    changed.data.changes[0].type === 'price' && changed.data.changes[0].newPrice === naan.price + 10, JSON.stringify(changed.data));
  const confirmed = await req('POST', '/api/order', { ...priceBody, confirmChanges: true });
  check('confirmed order at new server price', confirmed.status === 200 && confirmed.data.total === naan.price + 10, JSON.stringify(confirmed.data));
  // 5. Idempotency: same key retry = same order (even with confirm flag)
  const retry = await req('POST', '/api/order', { ...priceBody, confirmChanges: true });
  check('idempotent retry same order', retry.data.orderId === confirmed.data.orderId && retry.data.duplicate === true);

  // 7b. Availability change: qty > stock -> needsConfirm blocking, confirm still blocked
  const lassi = menu2.items.find((i) => i.name === 'Sweet Lassi');
  await req('POST', '/api/owner/menu/save', { id: lassi.id, name: lassi.name, price: lassi.price, stock: 1, category: lassi.category, veg: true, photoUrl: '/img/lassi.svg' }, owner.cookie);
  const availBody = {
    slug: 'spice-route-demo', code: t1.code, deviceId: 'opt-dev-2', idempotencyKey: 'opt-key-avail-1',
    items: [{ itemId: lassi.id, qty: 3 }], expectedPrices: { [lassi.id]: lassi.price },
  };
  const avail = await req('POST', '/api/order', availBody);
  check('insufficient stock asks update', avail.status === 409 && avail.data.needsConfirm === true &&
    avail.data.changes[0].type === 'insufficient' && avail.data.changes[0].available === 1, JSON.stringify(avail.data));
  const availConfirm = await req('POST', '/api/order', { ...availBody, confirmChanges: true });
  check('confirm cannot force unavailable qty', availConfirm.status === 409);
  const availFixed = await req('POST', '/api/order', { ...availBody, idempotencyKey: 'opt-key-avail-2', items: [{ itemId: lassi.id, qty: 1 }] });
  check('adjusted qty orders fine', availFixed.status === 200, JSON.stringify(availFixed.data));
  // sold-out crossing republishes menu (lassi stock now 0)
  const ptr3 = (await req('GET', `/api/menu/spice-route-demo/${t1.code}`)).data;
  const menu3 = (await req('GET', ptr3.menuUrl)).data;
  check('sold-out republished in menu snapshot', menu3.items.find((i) => i.id === lassi.id).stock === 0);

  // 8. SSE kitchen push: connect, place order, event arrives without polling
  const ssePromise = readSse('/api/kitchen/events', kitchen.cookie,
    (ev) => ev.orders && ev.orders.some((o) => o.table_label === t1.label && o.status === 'Placed' && o.id > availFixed.data.orderId));
  await new Promise((r) => setTimeout(r, 600));
  const coffee = menu3.items.find((i) => i.name === 'Cold Coffee');
  const o3 = await req('POST', '/api/order', {
    slug: 'spice-route-demo', code: t1.code, deviceId: 'opt-dev-3', idempotencyKey: 'opt-key-sse-1',
    items: [{ itemId: coffee.id, qty: 1 }], expectedPrices: { [coffee.id]: coffee.price },
  });
  check('SSE test order placed', o3.status === 200, JSON.stringify(o3.data));
  const sse = await ssePromise;
  check('kitchen SSE pushed new order', sse.events.length >= 2 && sse.events[sse.events.length - 1].orders.some((o) => o.id === o3.data.orderId),
    'events=' + sse.events.length);
  check('kitchen SSE needs auth', (await req('GET', '/api/kitchen/events')).status === 401);

  // 8b. SSE customer status: connect, kitchen confirms, status event arrives
  const statusPromise = readSse(`/api/order-events/${o3.data.orderId}?t=${encodeURIComponent(o3.data.statusToken)}`, null,
    (ev) => ev.status === 'Confirmed');
  await new Promise((r) => setTimeout(r, 600));
  const conf = await req('POST', '/api/kitchen/order-status', { orderId: o3.data.orderId, status: 'Confirmed' }, kitchen.cookie);
  check('kitchen status returns fresh board', conf.status === 200 && Array.isArray(conf.data.orders));
  const statusSse = await statusPromise;
  check('customer SSE pushed Confirmed', statusSse.events.some((e) => e.status === 'Confirmed'), JSON.stringify(statusSse.events.map((e) => e.status)));
  check('order SSE needs token', (await req('GET', '/api/order-events/' + o3.data.orderId)).status === 403);

  // photo endpoint: data-url upload served as image, not in menu JSON
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
  await req('POST', '/api/owner/menu/save', { name: 'Photo Dish', price: 199, stock: 5, category: 'Starters', veg: true, photoUrl: png }, owner.cookie);
  const ptr4 = (await req('GET', `/api/menu/spice-route-demo/${t1.code}`)).data;
  const menu4 = (await req('GET', ptr4.menuUrl)).data;
  const pd = menu4.items.find((i) => i.name === 'Photo Dish');
  check('uploaded photo not inline in menu JSON', pd && pd.photo_url.startsWith('/api/menu-photo/'), pd && pd.photo_url);
  const photoRes = await fetch(BASE + pd.photo_url);
  check('photo endpoint serves image immutable', photoRes.status === 200 && (photoRes.headers.get('content-type') || '').includes('image/png') &&
    (photoRes.headers.get('cache-control') || '').includes('immutable'));
  check('photo hash tamper 404', (await fetch(BASE + pd.photo_url.replace(/.$/, '0'))).status === 404);

  // static shell split + SW served
  const sw = await fetch(BASE + '/sw.js');
  check('sw.js served no-cache + allowed scope', sw.status === 200 && (sw.headers.get('cache-control') || '').includes('no-cache') &&
    sw.headers.get('service-worker-allowed') === '/');
  const cust = await (await fetch(BASE + '/customer.js')).text();
  check('customer bundle has no staff portals', !cust.includes('superPage') && !cust.includes('kitchenPage'));
  check('no polling code in bundles', !cust.includes('setInterval') &&
    !(await (await fetch(BASE + '/staff.js')).text()).includes('startPoll'));

  console.log(`\n${pass} passed, ${fail} failed`);
  return fail ? 1 : 0;
}

const child = spawn('node', ['server.js'], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, PORT: String(PORT), SQLITE_PATH: dbFile, SESSION_SECRET: 'test-secret-not-production', DATABASE_URL: '' },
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
