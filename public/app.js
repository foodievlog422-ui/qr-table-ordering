const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rs = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const fmtTime = (t) => { try { return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); } catch { return t; } };
let pollTimer = null;
function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2600);
}
async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
window.addEventListener('offline', () => document.getElementById('offline').classList.remove('hidden'));
window.addEventListener('online', () => { document.getElementById('offline').classList.add('hidden'); route(); });

function topbar(title, sub, right = '') {
  return `<div class="topbar"><div class="wrap"><div><h1>${esc(title)}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div><div>${right}</div></div></div>`;
}
function statusBadge(s) {
  const cls = s === 'Served' || s === 'Ready' ? 'green' : s === 'Rejected' ? 'red' : s === 'Placed' ? 'amber' : '';
  return `<span class="badge ${cls}">${esc(s)}</span>`;
}
function orderCard(o, actions = '') {
  return `<div class="order-card ${o.status === 'Placed' ? 'new' : ''}">
    <div class="spread"><strong>Order #${o.id} · ${esc(o.table_label)}</strong>${statusBadge(o.status)}</div>
    <div class="muted">${fmtTime(o.created_at)} · Total ${rs(o.total)}</div>
    <ul style="margin:8px 0 8px 18px">${(o.items || []).map((i) => `<li>${esc(i.name)} × ${i.qty} — ${rs(i.price * i.qty)}</li>`).join('')}</ul>
    ${o.note ? `<div class="muted">Note: ${esc(o.note)}</div>` : ''}
    ${o.reject_reason ? `<div class="muted">Reason: ${esc(o.reject_reason)}</div>` : ''}
    ${actions}</div>`;
}

/* ---------------- HOME ---------------- */
async function homePage() {
  let demo = null;
  try { demo = await api('/api/demo-info'); } catch {}
  app.innerHTML = topbar('QR Table Ordering', 'Scan table QR · order from phone · order goes straight to kitchen') + `
  <div class="wrap fade">
    <div class="card"><h2>For restaurant owners</h2>
      <p style="margin:10px 0">Har table par QR code lagao. Customer scan karke khud order karega — koi app download nahi, koi login nahi. Order seedha kitchen me jayega.</p>
      <div class="row"><a class="btn" href="/join">Add your restaurant</a><a class="btn secondary" href="/owner">Owner login</a><a class="btn secondary" href="/kitchen">Kitchen login</a></div>
    </div>
    ${demo ? `<div class="card"><h2>Try the demo — ${esc(demo.name)}</h2>
      <p class="muted" style="margin:8px 0">Customer bankar order karo, phir kitchen login karke order confirm karo.</p>
      <div class="row">${demo.tables.map((t) => `<a class="btn secondary small" href="/t/${demo.slug}/${t.code}">${esc(t.label)} menu</a>`).join('')}</div>
      <p style="margin-top:12px" class="muted">Demo owner login: mobile <strong>9000000001</strong> / password <strong>demo123</strong><br>
      Demo kitchen login: username <strong>demokitchen</strong> / password <strong>kitchen123</strong></p>
    </div>` : ''}
  </div>`;
}

/* ---------------- CUSTOMER ---------------- */
async function customerPage(slug, code) {
  let data;
  try { data = await api(`/api/menu/${encodeURIComponent(slug)}/${encodeURIComponent(code)}`); }
  catch (e) { app.innerHTML = topbar('QR Table Ordering', '') + `<div class="wrap"><div class="error">${esc(e.message)}</div></div>`; return; }
  const cart = new Map();
  const deviceId = localStorage.getItem('qr_device') || (() => { const id = Math.random().toString(36).slice(2); localStorage.setItem('qr_device', id); return id; })();
  const lastOrderKey = `qr_last_order_${slug}_${code}`;
  const cats = [...new Set(data.items.map((i) => i.category))];
  function cartCount() { let n = 0, total = 0; for (const [id, qty] of cart) { const it = data.items.find((i) => i.id === id); n += qty; total += it.price * qty; } return { n, total }; }
  function render() {
    const { n, total } = cartCount();
    app.innerHTML = topbar(data.restaurant.name, `Ordering for ${data.table.label} — no sign-up needed`) + `
    <div class="wrap fade" style="padding-bottom:90px">
      ${!data.open ? `<div class="error">Sorry, online ordering is paused for this restaurant right now. Please ask our staff.</div>` : ''}
      <div id="lastOrder"></div>
      ${cats.map((cat) => `<h2 class="cat-title">${esc(cat)}</h2><div class="grid">
        ${data.items.filter((i) => i.category === cat).map((i) => `
        <div class="menu-item">
          ${i.photo_url ? `<img src="${esc(i.photo_url)}" alt="${esc(i.name)}">` : ''}
          <div class="body">
            <div><span class="veg-dot ${Number(i.veg) ? '' : 'nonveg'}"></span><strong>${esc(i.name)}</strong></div>
            <div class="spread"><span class="price">${rs(i.price)}</span>
            ${Number(i.stock) <= 0 ? '<span class="soldout">Sold Out</span>' : ''}</div>
            ${Number(i.stock) > 0 && data.open ? `<div class="qty-row">
              <button data-dec="${i.id}">−</button><strong id="qty-${i.id}">${cart.get(i.id) || 0}</strong><button data-inc="${i.id}">+</button>
            </div>` : ''}
          </div>
        </div>`).join('')}
      </div>`).join('')}
    </div>
    ${n ? `<div class="cartbar" id="cartbar"><span>${n} item${n > 1 ? 's' : ''} · ${rs(total)}</span><strong>View cart →</strong></div>` : ''}`;
    app.querySelectorAll('[data-inc]').forEach((b) => b.onclick = () => {
      const id = Number(b.dataset.inc); const item = data.items.find((i) => i.id === id);
      const cur = cart.get(id) || 0;
      if (cur >= Number(item.stock)) return toast('Only ' + item.stock + ' left');
      cart.set(id, cur + 1); render();
      const q = document.getElementById('qty-' + id); if (q) q.classList.add('pop');
      toast(item.name + ' added to cart');
    });
    app.querySelectorAll('[data-dec]').forEach((b) => b.onclick = () => {
      const id = Number(b.dataset.dec); const cur = (cart.get(id) || 0) - 1;
      if (cur <= 0) cart.delete(id); else cart.set(id, cur);
      render();
    });
    const bar = document.getElementById('cartbar');
    if (bar) bar.onclick = showCart;
    showLastOrder();
  }
  async function showLastOrder() {
    const id = localStorage.getItem(lastOrderKey);
    const box = document.getElementById('lastOrder');
    if (!id || !box) return;
    try {
      const o = await api('/api/order-status/' + id);
      box.innerHTML = `<div class="card"><div class="spread"><strong>Your order #${o.id} · ${esc(o.tableLabel)}</strong>${statusBadge(o.status)}</div>
        <div class="muted">${o.items.map((i) => esc(i.name) + ' × ' + i.qty).join(', ')} · ${rs(o.total)}</div>
        ${o.status === 'Rejected' ? `<div class="error">Sorry, this order was rejected: ${esc(o.rejectReason)}</div>` : ''}
        <a href="/order/${o.id}">Track order →</a></div>`;
    } catch {}
  }
  function showCart() {
    const { total } = cartCount();
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.innerHTML = `<div class="panel">
      <div class="spread"><h2>Your cart · ${esc(data.table.label)}</h2><button class="btn secondary small" id="closeCart">Close</button></div>
      ${[...cart].map(([id, qty]) => { const i = data.items.find((x) => x.id === id); return `<div class="spread" style="padding:10px 0;border-bottom:1px solid #eee2cc"><span>${esc(i.name)} × ${qty}</span><strong>${rs(i.price * qty)}</strong></div>`; }).join('')}
      <div class="spread" style="padding:12px 0"><strong>Total</strong><strong>${rs(total)}</strong></div>
      <label>Note for kitchen (optional)</label>
      <textarea id="note" rows="2" placeholder="Less spicy, no onion…"></textarea>
      <div id="cartErr"></div>
      <button class="btn" id="placeOrder" style="width:100%">Place order</button>
    </div>`;
    document.body.appendChild(sheet);
    sheet.querySelector('#closeCart').onclick = () => sheet.remove();
    sheet.onclick = (e) => { if (e.target === sheet) sheet.remove(); };
    sheet.querySelector('#placeOrder').onclick = async (e) => {
      e.target.disabled = true; e.target.textContent = 'Placing order…';
      try {
        const out = await api('/api/order', {
          slug, code, deviceId,
          note: sheet.querySelector('#note').value,
          items: [...cart].map(([itemId, qty]) => ({ itemId, qty })),
        });
        localStorage.setItem(lastOrderKey, out.orderId);
        sheet.remove();
        location.href = '/order/' + out.orderId;
      } catch (err) {
        sheet.querySelector('#cartErr').innerHTML = `<div class="error">${esc(err.message)}</div>`;
        e.target.disabled = false; e.target.textContent = 'Place order';
      }
    };
  }
  render();
}

async function orderStatusPage(id) {
  async function render() {
    try {
      const o = await api('/api/order-status/' + id);
      const steps = ['Placed', 'Confirmed', 'Preparing', 'Ready', 'Served'];
      const idx = steps.indexOf(o.status);
      app.innerHTML = topbar(o.restaurant, '') + `<div class="wrap fade">
        <div class="card" style="text-align:center">
          ${o.status === 'Rejected' ? '<div class="success-check" style="background:#b23a2e">!</div>' : '<div class="success-check">✓</div>'}
          <h2>${o.status === 'Rejected' ? 'Order rejected' : 'Order placed!'}</h2>
          <p style="margin:8px 0">Order <strong>#${o.id}</strong> · ${esc(o.tableLabel)} · ${rs(o.total)}</p>
          ${o.status === 'Rejected' ? `<div class="error">Reason: ${esc(o.rejectReason)}</div>`
            : `<div class="steps">${steps.map((s, i) => `<div class="${i <= idx ? 'done' : ''}"><div class="dot"></div>${s}</div>`).join('')}</div>
               <p class="muted">Status updates automatically. You can keep this page open.</p>`}
          <ul style="text-align:left;margin:14px 0 14px 20px">${o.items.map((i) => `<li>${esc(i.name)} × ${i.qty} — ${rs(i.price * i.qty)}</li>`).join('')}</ul>
        </div></div>`;
      if (['Served', 'Rejected'].includes(o.status)) stopPoll();
    } catch (e) {
      app.innerHTML = topbar('Order', '') + `<div class="wrap"><div class="error">${esc(e.message)}</div></div>`;
      stopPoll();
    }
  }
  await render();
  pollTimer = setInterval(render, 3000);
}

/* ---------------- JOIN / OWNER ---------------- */
function joinPage() {
  app.innerHTML = topbar('Add your restaurant', 'QR table ordering for your restaurant') + `
  <div class="wrap fade"><div class="card" style="max-width:480px;margin:20px auto">
    <h2>Create your account</h2><div id="err"></div>
    <label>Restaurant name</label><input id="restaurantName">
    <label>Your name</label><input id="ownerName">
    <label>Mobile number (10 digit)</label><input id="mobile" inputmode="numeric" maxlength="10">
    <label>Password (6+ characters)</label><input id="password" type="password">
    <button class="btn" id="go" style="width:100%">Create account</button>
    <p class="muted" style="margin-top:12px">Already registered? <a href="/owner">Owner login</a></p>
    <p class="muted">After signup, your restaurant stays inactive until your subscription is activated by us.</p>
  </div></div>`;
  document.getElementById('go').onclick = async () => {
    try {
      const out = await api('/api/owner/register', {
        restaurantName: v('restaurantName'), ownerName: v('ownerName'), mobile: v('mobile'), password: v('password'),
      });
      toast(out.note); location.href = '/owner';
    } catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
}
const v = (id) => document.getElementById(id).value.trim();

async function ownerPage() {
  const me = await api('/api/me');
  if (me.role !== 'owner') {
    app.innerHTML = topbar('Owner login', 'Restaurant admin panel') + `
    <div class="wrap fade"><div class="card" style="max-width:420px;margin:20px auto">
      <h2>Login</h2><div id="err"></div>
      <label>Mobile number</label><input id="mobile" inputmode="numeric">
      <label>Password</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%">Login</button>
      <p class="muted" style="margin-top:12px">New restaurant? <a href="/join">Add your restaurant</a></p>
    </div></div>`;
    document.getElementById('go').onclick = async () => {
      try { await api('/api/owner/login', { mobile: v('mobile'), password: v('password') }); route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  const r = me.restaurant;
  app.innerHTML = topbar(r.name, 'Admin panel', '<button class="btn secondary small" id="logout">Logout</button>') + `
  <div class="wrap fade">
    ${!r.active ? `<div class="error">Your subscription is not active yet, so customers cannot place orders. Monthly price: ${rs(r.monthly_price)}${r.paid_until ? ' · Paid until ' + esc(String(r.paid_until).slice(0, 10)) : ''}. Please contact us to activate.</div>`
      : `<div class="ok-msg">Subscription active · ${rs(r.monthly_price)}/month${r.paid_until ? ' · Paid until ' + esc(String(r.paid_until).slice(0, 10)) : ''}</div>`}
    <div class="tabs">
      <button data-tab="orders" class="on">Orders</button><button data-tab="menu">Menu items</button>
      <button data-tab="tables">Tables & QR</button><button data-tab="kitchen">Kitchen logins</button>
    </div>
    <div id="tabBody"></div>
  </div>`;
  document.getElementById('logout').onclick = async () => { await api('/api/logout', {}); route(); };
  const tabs = app.querySelectorAll('[data-tab]');
  tabs.forEach((b) => b.onclick = () => { tabs.forEach((x) => x.classList.remove('on')); b.classList.add('on'); stopPoll(); ownerTab(b.dataset.tab); });
  ownerTab('orders');
}

async function ownerTab(tab) {
  const box = document.getElementById('tabBody');
  box.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  if (tab === 'orders') {
    const render = async () => {
      const { orders } = await api('/api/owner/orders');
      box.innerHTML = orders.length ? orders.map((o) => orderCard(o)).join('') : '<div class="card">No orders yet.</div>';
    };
    await render(); pollTimer = setInterval(render, 5000);
  }
  if (tab === 'menu') {
    const { items } = await api('/api/owner/menu');
    box.innerHTML = `
    <div class="card"><h3>Add / edit item</h3><div id="err"></div>
      <input type="hidden" id="itemId">
      <label>Item name</label><input id="name">
      <div class="row"><div style="flex:1"><label>Price (₹)</label><input id="price" type="number"></div>
      <div style="flex:1"><label>Quantity / stock</label><input id="stock" type="number" value="50"></div></div>
      <div class="row"><div style="flex:1"><label>Category</label><input id="category" value="Main Course"></div>
      <div style="flex:1"><label>Type</label><select id="veg"><option value="1">Veg</option><option value="0">Non-veg</option></select></div></div>
      <label>Photo</label><input id="photo" type="file" accept="image/*">
      <div id="photoPrev"></div>
      <button class="btn" id="saveItem">Save item</button>
    </div>
    ${items.map((i) => `<div class="card spread"><span><span class="veg-dot ${Number(i.veg) ? '' : 'nonveg'}"></span><strong>${esc(i.name)}</strong> · ${rs(i.price)} · ${esc(i.category)} · stock ${i.stock}${Number(i.stock) <= 0 ? ' · <span class="soldout">Sold Out</span>' : ''}</span>
      <span class="row"><button class="btn secondary small" data-edit="${i.id}">Edit</button><button class="btn danger small" data-del="${i.id}">Delete</button></span></div>`).join('')}`;
    let photoData = '';
    document.getElementById('photo').onchange = (e) => {
      const file = e.target.files[0]; if (!file) return;
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        const scale = Math.min(1, 700 / img.width);
        c.width = img.width * scale; c.height = img.height * scale;
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        photoData = c.toDataURL('image/jpeg', 0.78);
        document.getElementById('photoPrev').innerHTML = `<img src="${photoData}" style="width:140px;border-radius:9px;margin-bottom:10px">`;
      };
      img.src = URL.createObjectURL(file);
    };
    box.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => {
      const i = items.find((x) => x.id === Number(b.dataset.edit));
      document.getElementById('itemId').value = i.id;
      document.getElementById('name').value = i.name;
      document.getElementById('price').value = i.price;
      document.getElementById('stock').value = i.stock;
      document.getElementById('category').value = i.category;
      document.getElementById('veg').value = Number(i.veg) ? '1' : '0';
      photoData = i.photo_url || '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    box.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      if (!confirm('Delete this item?')) return;
      await api('/api/owner/menu/delete', { id: Number(b.dataset.del) }); ownerTab('menu');
    });
    document.getElementById('saveItem').onclick = async () => {
      try {
        await api('/api/owner/menu/save', {
          id: document.getElementById('itemId').value || null, name: v('name'), price: v('price'),
          stock: v('stock'), category: v('category'), veg: document.getElementById('veg').value === '1', photoUrl: photoData,
        });
        toast('Item saved'); ownerTab('menu');
      } catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
  }
  if (tab === 'tables') {
    const { tables } = await api('/api/owner/tables');
    box.innerHTML = `
    <p class="muted">Each table QR has a permanent code. Renaming a table will not change its printed QR.</p>
    <div class="card"><h3>Add table</h3><div class="row"><input id="newTable" placeholder="Table 7 / Window Seat" style="flex:1;margin:0">
      <button class="btn" id="addTable">Add</button></div></div>
    <div class="grid">${tables.map((t) => `<div class="card" style="text-align:center">
      <h3>${esc(t.label)}</h3>
      <img class="qr-img" src="${t.qr}" alt="QR for ${esc(t.label)}">
      <div class="muted" style="word-break:break-all">${esc(t.link)}</div>
      <div class="row" style="justify-content:center;margin-top:10px">
        <a class="btn small" href="${t.qr}" download="${esc(t.label)}-QR.png">Download QR</a>
        <button class="btn secondary small" data-rename="${t.id}">Rename</button>
        <button class="btn danger small" data-delt="${t.id}">Delete</button>
      </div></div>`).join('')}</div>`;
    document.getElementById('addTable').onclick = async () => {
      try { await api('/api/owner/tables/save', { label: v('newTable') }); ownerTab('tables'); }
      catch (e) { toast(e.message); }
    };
    box.querySelectorAll('[data-rename]').forEach((b) => b.onclick = async () => {
      const label = prompt('New table name (QR code will stay the same):');
      if (!label) return;
      await api('/api/owner/tables/save', { id: Number(b.dataset.rename), label }); ownerTab('tables');
    });
    box.querySelectorAll('[data-delt]').forEach((b) => b.onclick = async () => {
      if (!confirm('Delete this table? Its printed QR will stop working.')) return;
      await api('/api/owner/tables/delete', { id: Number(b.dataset.delt) }); ownerTab('tables');
    });
  }
  if (tab === 'kitchen') {
    const { users } = await api('/api/owner/kitchen-users');
    box.innerHTML = `
    <div class="card"><h3>Create kitchen login</h3><div id="err"></div>
      <label>Username</label><input id="kuser">
      <label>Password (6+ characters)</label><input id="kpass">
      <button class="btn" id="addK">Create login</button></div>
    ${users.map((u) => `<div class="card spread"><strong>${esc(u.username)}</strong>
      <span class="row"><button class="btn secondary small" data-reset="${u.id}">Reset password</button>
      <button class="btn danger small" data-delk="${u.id}">Delete</button></span></div>`).join('') || '<div class="card">No kitchen logins yet.</div>'}`;
    document.getElementById('addK').onclick = async () => {
      try { await api('/api/owner/kitchen-users/save', { username: v('kuser'), password: v('kpass') }); toast('Kitchen login created'); ownerTab('kitchen'); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    box.querySelectorAll('[data-reset]').forEach((b) => b.onclick = async () => {
      const password = prompt('New password (6+ characters):');
      if (!password) return;
      try { await api('/api/owner/kitchen-users/save', { id: Number(b.dataset.reset), password }); toast('Password reset'); }
      catch (e) { toast(e.message); }
    });
    box.querySelectorAll('[data-delk]').forEach((b) => b.onclick = async () => {
      if (!confirm('Delete this kitchen login?')) return;
      await api('/api/owner/kitchen-users/delete', { id: Number(b.dataset.delk) }); ownerTab('kitchen');
    });
  }
}

/* ---------------- KITCHEN ---------------- */
async function kitchenPage() {
  const me = await api('/api/me');
  if (!['kitchen', 'owner'].includes(me.role)) {
    app.innerHTML = topbar('Kitchen login', 'See and confirm orders') + `
    <div class="wrap fade"><div class="card" style="max-width:420px;margin:20px auto">
      <h2>Login</h2><div id="err"></div>
      <label>Username</label><input id="username">
      <label>Password</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%">Login</button>
    </div></div>`;
    document.getElementById('go').onclick = async () => {
      try { await api('/api/kitchen/login', { username: v('username'), password: v('password') }); route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  let soundOn = false, knownIds = new Set(), firstLoad = true;
  app.innerHTML = topbar(me.restaurant.name + ' — Kitchen', 'New orders appear automatically',
    `<span class="row"><button class="btn secondary small" id="soundBtn">Enable sound</button><button class="btn secondary small" id="logout">Logout</button></span>`) +
    `<div class="wrap fade"><div id="orders"></div></div>`;
  document.getElementById('logout').onclick = async () => { await api('/api/logout', {}); route(); };
  document.getElementById('soundBtn').onclick = (e) => { soundOn = true; e.target.textContent = 'Sound on ✓'; beep(); };
  function beep() {
    if (!soundOn) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination); o.frequency.value = 880; g.gain.value = 0.15;
      o.start(); o.stop(ctx.currentTime + 0.35);
    } catch {}
  }
  const nextBtn = { Placed: ['Confirmed', 'Confirm order'], Confirmed: ['Preparing', 'Start preparing'], Preparing: ['Ready', 'Mark ready'], Ready: ['Served', 'Mark served'] };
  async function render() {
    try {
      const { orders } = await api('/api/kitchen/orders');
      const newOnes = orders.filter((o) => o.status === 'Placed' && !knownIds.has(o.id));
      if (!firstLoad && newOnes.length) { beep(); toast('New order from ' + newOnes[0].table_label); }
      knownIds = new Set(orders.map((o) => o.id)); firstLoad = false;
      document.getElementById('orders').innerHTML = orders.length ? orders.map((o) => {
        const next = nextBtn[o.status];
        return orderCard(o, `<div class="row" style="margin-top:10px">
          ${next ? `<button class="btn small" data-status="${next[0]}" data-id="${o.id}">${next[1]}</button>` : ''}
          ${o.status === 'Placed' ? `<button class="btn danger small" data-reject="${o.id}">Reject</button>` : ''}
        </div>`);
      }).join('') : '<div class="card">No active orders. New orders will appear here automatically.</div>';
      app.querySelectorAll('[data-status]').forEach((b) => b.onclick = async () => {
        await api('/api/kitchen/order-status', { orderId: Number(b.dataset.id), status: b.dataset.status }); render();
      });
      app.querySelectorAll('[data-reject]').forEach((b) => b.onclick = async () => {
        const reason = prompt('Reason for rejecting (customer will see this):', 'Item finished');
        if (reason === null) return;
        await api('/api/kitchen/order-status', { orderId: Number(b.dataset.reject), status: 'Rejected', reason }); render();
      });
    } catch (e) {
      document.getElementById('offline').classList.remove('hidden');
    }
  }
  await render();
  pollTimer = setInterval(render, 3000);
}

/* ---------------- SUPER ADMIN ---------------- */
async function superPage() {
  const st = await api('/api/superadmin/status');
  if (st.setupNeeded) {
    app.innerHTML = topbar('Super Admin setup', 'One-time setup — only for the system owner') + `
    <div class="wrap fade"><div class="card" style="max-width:420px;margin:20px auto">
      <h2>Create your Super Admin account</h2>
      <p class="muted" style="margin:8px 0">This can be done only once. Do it now, before sharing any link.</p><div id="err"></div>
      <label>Username</label><input id="username">
      <label>Password (8+ characters)</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%">Create account</button>
    </div></div>`;
    document.getElementById('go').onclick = async () => {
      try { await api('/api/superadmin/setup', { username: v('username'), password: v('password') }); route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  if (!st.loggedIn) {
    app.innerHTML = topbar('Super Admin', 'System owner dashboard') + `
    <div class="wrap fade"><div class="card" style="max-width:420px;margin:20px auto">
      <h2>Login</h2><div id="err"></div>
      <label>Username</label><input id="username">
      <label>Password</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%">Login</button>
    </div></div>`;
    document.getElementById('go').onclick = async () => {
      try { await api('/api/superadmin/login', { username: v('username'), password: v('password') }); route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  const data = await api('/api/superadmin/restaurants');
  const totalCollected = data.restaurants.reduce((s, r) => s + r.collected, 0);
  app.innerHTML = topbar('Super Admin Dashboard', 'All restaurants · subscriptions · owner link',
    '<button class="btn secondary small" id="logout">Logout</button>') + `
  <div class="wrap fade">
    <div class="card"><h3>Restaurant owner signup link</h3>
      <p class="muted" style="margin:6px 0">Ye link restaurant owners ko bhejo. Isse woh apna restaurant add karke QR banayenge aur admin/kitchen khud handle karenge.</p>
      <div class="row"><input id="joinLink" value="${esc(data.joinLink)}" readonly style="flex:1;margin:0">
      <button class="btn" id="copyLink">Copy link</button></div>
    </div>
    <div class="card spread"><span><strong>${data.restaurants.length}</strong> restaurants · <strong>${data.restaurants.filter((r) => r.active).length}</strong> active · Collected <strong>${rs(totalCollected)}</strong></span>
      <span class="row"><label>Default price for new restaurants (₹/month)</label>
      <input id="defaultPrice" type="number" value="${data.defaultPrice}" style="width:110px;margin:0">
      <button class="btn small" id="saveDefault">Save</button></span>
    </div>
    ${data.restaurants.map((r) => `<div class="card">
      <div class="spread"><h3>${esc(r.name)} ${r.is_demo ? '<span class="badge">Demo</span>' : ''}</h3>
        ${r.active ? '<span class="badge green">Active</span>' : '<span class="badge red">Inactive / expired</span>'}</div>
      <div class="muted">${esc(r.owner_name)} · ${esc(r.mobile)} · /t/${esc(r.slug)}/… · ${r.orderCount} orders · Sales ${rs(r.sales)} · Collected ${rs(r.collected)}</div>
      <div class="row" style="margin-top:12px">
        <span><label>Monthly price ₹</label><input id="price-${r.id}" type="number" value="${r.monthly_price}" style="width:110px;margin:0"></span>
        <span><label>Paid until</label><input id="until-${r.id}" type="date" value="${r.paid_until ? String(r.paid_until).slice(0, 10) : ''}" style="width:165px;margin:0"></span>
        <button class="btn small" data-save="${r.id}">Save</button>
        <button class="btn small" data-paid="${r.id}">Mark paid (1 month)</button>
        ${r.active ? `<button class="btn danger small" data-toggle="${r.id}" data-to="inactive">Deactivate</button>`
                   : `<button class="btn small" data-toggle="${r.id}" data-to="active">Activate</button>`}
        <button class="btn secondary small" data-detail="${r.id}">View</button>
        <button class="btn danger small" data-delr="${r.id}">Delete</button>
      </div>
      <div id="detail-${r.id}"></div>
    </div>`).join('')}
  </div>`;
  document.getElementById('logout').onclick = async () => { await api('/api/logout', {}); route(); };
  document.getElementById('copyLink').onclick = async () => {
    const input = document.getElementById('joinLink');
    try { await navigator.clipboard.writeText(input.value); toast('Link copied'); }
    catch { input.select(); document.execCommand('copy'); toast('Link copied'); }
  };
  document.getElementById('saveDefault').onclick = async () => {
    await api('/api/superadmin/default-price', { price: v('defaultPrice') }); toast('Default price saved');
  };
  app.querySelectorAll('[data-save]').forEach((b) => b.onclick = async () => {
    await api('/api/superadmin/restaurant/update', { id: Number(b.dataset.save), monthlyPrice: v('price-' + b.dataset.save), paidUntil: v('until-' + b.dataset.save) || null });
    toast('Saved'); route();
  });
  app.querySelectorAll('[data-paid]').forEach((b) => b.onclick = async () => {
    const out = await api('/api/superadmin/restaurant/mark-paid', { id: Number(b.dataset.paid), months: 1 });
    toast(`Payment recorded ${rs(out.amount)} · Paid until ${out.paidUntil}`); route();
  });
  app.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = async () => {
    await api('/api/superadmin/restaurant/update', { id: Number(b.dataset.toggle), status: b.dataset.to }); route();
  });
  app.querySelectorAll('[data-delr]').forEach((b) => b.onclick = async () => {
    if (!confirm('Delete this restaurant and all its data?')) return;
    await api('/api/superadmin/restaurant/delete', { id: Number(b.dataset.delr) }); route();
  });
  app.querySelectorAll('[data-detail]').forEach((b) => b.onclick = async () => {
    const d = await api('/api/superadmin/restaurant/detail?id=' + b.dataset.detail);
    document.getElementById('detail-' + b.dataset.detail).innerHTML = `
      <hr style="margin:14px 0;border:0;border-top:1px solid #eee2cc">
      <p><strong>Tables:</strong> ${d.tables.map((t) => esc(t.label) + ' (' + esc(t.code) + ')').join(', ') || 'none'}</p>
      <p style="margin:6px 0"><strong>Menu:</strong> ${d.items.map((i) => esc(i.name) + ' ' + rs(i.price)).join(', ') || 'empty'}</p>
      <p><strong>Payments:</strong> ${d.payments.map((p) => rs(p.amount) + ' · ' + fmtTime(p.created_at)).join(' | ') || 'none recorded'}</p>
      <h4 style="margin:10px 0 4px">Recent orders</h4>
      ${d.orders.slice(0, 10).map((o) => orderCard(o)).join('') || '<p class="muted">No orders</p>'}`;
  });
}

/* ---------------- ROUTER ---------------- */
function route() {
  stopPoll();
  const path = location.pathname;
  let m;
  if (path === '/') return homePage();
  if (path === '/join') return joinPage();
  if (path === '/owner') return ownerPage();
  if (path === '/kitchen') return kitchenPage();
  if (path === '/superadmin') return superPage();
  if ((m = path.match(/^\/t\/([^/]+)\/([^/]+)$/))) return customerPage(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
  if ((m = path.match(/^\/order\/(\d+)$/))) return orderStatusPage(m[1]);
  app.innerHTML = topbar('QR Table Ordering', '') + '<div class="wrap"><div class="error">Page not found.</div></div>';
}
route();
