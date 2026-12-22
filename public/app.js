const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rs = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const fmtTime = (t) => { try { return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); } catch { return t; } };
let pollTimer = null;
let ownerMe = null; // logged-in owner info for the Profile tab
let ownerGo = null; // switch owner bottom-nav tab (set by ownerPage)
function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2600);
}
const inFlightGets = new Map();
async function api(path, body, timeoutMs = 15000) {
  if (!body && inFlightGets.has(path)) return inFlightGets.get(path); // dedupe identical GETs
  const run = (async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(path, body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal }
        : { signal: ctl.signal });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { const e = new Error(data.error || 'Something went wrong'); e.data = data; throw e; }
      return data;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Network slow hai. Dobara try karo.');
      throw e;
    } finally { clearTimeout(timer); }
  })();
  if (!body) { inFlightGets.set(path, run); run.finally(() => inFlightGets.delete(path)).catch(() => {}); }
  return run;
}
// Button busy state: immediate feedback, disable only this button, always restore.
async function withBusy(btn, fn) {
  if (!btn || btn.disabled) return;
  const old = btn.textContent;
  btn.disabled = true; btn.classList.add('busy'); btn.textContent = 'Please wait…';
  try { return await fn(); }
  finally { btn.disabled = false; btn.classList.remove('busy'); btn.textContent = old; }
}
// Polling helper: no overlap, pause when tab hidden, skip while user is typing/modal open.
function startPoll(fn, ms) {
  let running = false;
  const tick = async () => {
    if (running || document.hidden) return;
    const ae = document.activeElement;
    if (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return;
    if (document.querySelector('.sheet')) return;
    running = true;
    try { await fn(); } catch {} finally { running = false; }
  };
  pollTimer = setInterval(tick, ms);
  return tick;
}
window.addEventListener('offline', () => document.getElementById('offline').classList.remove('hidden'));
window.addEventListener('online', () => { document.getElementById('offline').classList.add('hidden'); route(); });

const brand = '<div class="brand">table<span>flow</span></div>';
function topbar(title, sub, right = '') {
  return `<div class="topbar"><div class="wrap"><div>${brand}<h1 style="margin-top:8px">${esc(title)}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div><div>${right}</div></div></div>`;
}
function statusBadge(s) {
  const cls = s === 'Served' || s === 'Ready' ? 'green' : s === 'Rejected' ? 'red' : s === 'Placed' ? 'amber' : s === 'Preparing' ? 'blue' : '';
  const label = s === 'Placed' ? 'New' : s;
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}
function orderCard(o, actions = '') {
  return `<div class="order-card ${o.status === 'Placed' ? 'new' : ''}">
    <div class="spread"><span class="oid">Order #${o.id}</span>${statusBadge(o.status)}</div>
    <div class="big-table">${esc(o.table_label)}</div>
    <div class="time">${fmtTime(o.created_at)} · Total ${rs(o.total)}</div>
    <hr>
    ${(o.items || []).map((i) => `<div class="item-line"><span>${esc(i.name)}</span><b>× ${i.qty} · ${rs(i.price * i.qty)}</b></div>`).join('')}
    ${o.note ? `<div class="note">Note: ${esc(o.note)}</div>` : ''}
    ${o.reject_reason ? `<div class="note">Reason: ${esc(o.reject_reason)}</div>` : ''}
    ${actions}</div>`;
}
/* Portal shell with sidebar (owner / kitchen / super admin) */
function shell({ restLabel, nav, profileName, profileSub, crumb, title, sub, right = '', body }) {
  return `<div class="shell fade">
    <aside class="sidebar">${brand}<div class="rest">${esc(restLabel)}</div>
      <nav>${nav}</nav>
      <div class="profile"><div class="avatar">👤</div><div><b>${esc(profileName)}</b><small>${esc(profileSub)}</small></div></div>
    </aside>
    <main class="main">
      <div class="mobilebrand">${brand}<span>${right}</span></div>
      <div class="crumb">tableflow / <b>${esc(crumb)}</b></div>
      <div class="top"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div><div class="row">${right}</div></div>
      ${body}
    </main>
  </div>`;
}
function authShell(title, sub, inner) {
  return `<div class="topbar"><div class="wrap">${brand}</div></div>
  <div class="auth-wrap fade"><div class="auth-card">
    <div class="kicker">${esc(sub)}</div>
    <h2 style="font-size:22px;font-weight:850;margin:6px 0 14px">${esc(title)}</h2>
    ${inner}
  </div></div>`;
}

/* ---------------- HOME ---------------- */
async function homePage() {
  // Render the shell instantly; the demo box fills in when its API returns
  // instead of blocking the whole page on it.
  app.innerHTML = `
  <div class="topbar"><div class="wrap">${brand}<div class="row"><a class="btn secondary small" href="/owner">Owner login</a><a class="btn secondary small" href="/kitchen">Kitchen login</a></div></div></div>
  <div class="hero-band fade"><div class="wrap">
    <div class="kicker">QR table ordering</div>
    <h1>Your table. Your favourites. <span>Ordered in seconds.</span></h1>
    <p>Har table par QR code lagao. Customer scan karke khud order karega — koi app download nahi, koi login nahi. Order seedha kitchen me jayega, table number ke saath.</p>
    <div class="row"><a class="btn" href="/join">Add your restaurant</a><a class="btn secondary" href="/owner">Owner login</a></div>
  </div></div>
  <div class="wrap fade"><div id="demoBox"></div></div>`;
  try {
    const demo = await api('/api/demo-info');
    const box = document.getElementById('demoBox');
    if (box && demo) box.innerHTML = `<div class="panel"><div class="panelhead"><h2>Try the demo — ${esc(demo.name)}</h2><span class="live-pill">● DEMO LIVE</span></div>
      <p class="muted" style="margin-bottom:12px">Customer bankar order karo, phir kitchen login karke order confirm karo.</p>
      <div class="row">${demo.tables.map((t) => `<a class="btn secondary small" href="/t/${encodeURIComponent(demo.slug)}/${encodeURIComponent(t.code)}">${esc(t.label)} menu</a>`).join('')}</div>
      <p style="margin-top:14px" class="muted">Customer demo hai — table menu kholkar order try karo. Owner/kitchen demo login production me band hai.</p>
    </div>`;
  } catch {}
}

/* ---------------- CUSTOMER ---------------- */
async function customerPage(slug, code) {
  // Instant paint: render the last seen menu for this table from session cache
  // immediately, then refresh in the background (stale-while-revalidate).
  // First-ever scan shows a skeleton shell instead of a blank spinner page.
  const menuCacheKey = `qr_menu_${slug}_${code}`;
  let cached = null;
  try { cached = JSON.parse(sessionStorage.getItem(menuCacheKey) || 'null'); } catch {}
  let data = cached && Date.now() - cached.at < 5 * 60 * 1000 ? cached.data : null;
  const freshP = api(`/api/menu/${encodeURIComponent(slug)}/${encodeURIComponent(code)}`)
    .then((d) => { try { sessionStorage.setItem(menuCacheKey, JSON.stringify({ at: Date.now(), data: d })); } catch {} return d; });
  if (!data) {
    app.innerHTML = `<div class="cust fade"><div class="cust-head">
      <div class="kicker">Welcome to</div><div class="name">Menu load ho raha hai…</div></div>
      <main>${'<div class="skel"></div>'.repeat(4)}
      <p class="muted" style="text-align:center">Powered by <strong>tableflow</strong></p></main></div>`;
    try { data = await freshP; }
    catch (e) { app.innerHTML = topbar('Tableflow', '') + `<div class="wrap"><div class="error">${esc(e.message)}</div></div>`; return; }
  }
  const cart = new Map();
  const deviceId = localStorage.getItem('qr_device') || (() => { const id = Math.random().toString(36).slice(2); localStorage.setItem('qr_device', id); return id; })();
  const lastOrderKey = `qr_last_order_${slug}_${code}`;
  let cats = [...new Set(data.items.map((i) => i.category))];
  const catEmoji = (c) => /burger/i.test(c) ? '🍔' : /pizza/i.test(c) ? '🍕' : /biryani|rice/i.test(c) ? '🍛' : /south|dosa/i.test(c) ? '🥞' : /chinese|noodle/i.test(c) ? '🍜' : /beverage|drink|coffee/i.test(c) ? '🥤' : /dessert|sweet/i.test(c) ? '🍰' : /bread|naan/i.test(c) ? '🫓' : /starter/i.test(c) ? '🍢' : '🍽️';
  let activeCat = 'All', vegOnly = false, searchQ = '';
  function cartCount() { let n = 0, total = 0; for (const [id, qty] of cart) { const it = data.items.find((i) => i.id === id); if (!it) continue; n += qty; total += it.price * qty; } return { n, total }; }
  function dishHtml(i) {
    const qty = cart.get(i.id) || 0;
    const soldOut = Number(i.stock) <= 0;
    return `<div class="dish">
      <div class="info">
        <div><span class="veg-dot ${Number(i.veg) ? '' : 'nonveg'}"></span><span class="muted" style="font-size:11px;font-weight:700">${esc(i.category)}</span></div>
        <h3>${esc(i.name)}</h3>
        <div class="desc">${soldOut ? '<span class="soldout">Sold out</span>' : 'Freshly prepared, just for you.'}</div>
        <div class="price">${rs(i.price)}</div>
      </div>
      <div class="photo">
        ${i.photo_url ? `<img class="pic" loading="lazy" src="${esc(i.photo_url)}" alt="${esc(i.name)}">` : '<div class="pic" style="width:116px;height:100px;border-radius:12px;background:#f4eee9;display:grid;place-items:center;font-size:34px">🍽️</div>'}
        ${!soldOut && data.open ? (qty === 0
          ? `<button class="add-btn" data-inc="${i.id}">ADD +</button>`
          : `<div class="qty-ctl"><button data-dec="${i.id}">−</button><strong id="qty-${i.id}">${qty}</strong><button data-inc="${i.id}">+</button></div>`) : ''}
      </div>
    </div>`;
  }
  function render() {
    const { n, total } = cartCount();
    const visible = data.items.filter((i) =>
      (activeCat === 'All' || i.category === activeCat) &&
      (!vegOnly || Number(i.veg)) &&
      (!searchQ || i.name.toLowerCase().includes(searchQ)));
    const groups = activeCat === 'All' ? cats : [activeCat];
    app.innerHTML = `<div class="cust fade">
      <div class="cust-head">
        <div class="spread"><div><div class="kicker">Welcome to</div><div class="name">${esc(data.restaurant.name)}</div></div>
        <span class="table-pill">▦ ${esc(data.table.label)}</span></div>
        <div class="search">⌕<input id="search" placeholder="What are you craving?" value="${esc(searchQ)}"></div>
      </div>
      <main>
        ${!data.open ? `<div class="error">Sorry, online ordering is paused for this restaurant right now. Please ask our staff.</div>` : ''}
        <div class="hero"><div><small>GOOD FOOD, GOOD MOOD</small><h2>Your table. Your favourites.</h2><p>Freshly prepared, just for you.</p></div><span class="hero-emoji">🍔</span></div>
        <div id="lastOrder"></div>
        <div class="heading">What are you craving?</div>
        <div class="cats">
          <button class="cat ${activeCat === 'All' ? 'active' : ''}" data-cat="All"><i>🍽️</i>All</button>
          ${cats.map((c) => `<button class="cat ${activeCat === c ? 'active' : ''}" data-cat="${esc(c)}"><i>${catEmoji(c)}</i>${esc(c)}</button>`).join('')}
        </div>
        <div class="chips" style="margin-top:14px">
          <button class="chip ${!vegOnly ? 'on' : ''}" id="chipAll">All items</button>
          <button class="chip ${vegOnly ? 'on' : ''}" id="chipVeg">🟢 Veg only</button>
        </div>
        ${visible.length ? groups.map((cat) => {
          const list = visible.filter((i) => i.category === cat);
          return list.length ? `<div class="heading">${esc(cat)}</div>${list.map(dishHtml).join('')}` : '';
        }).join('') : '<div class="empty" style="margin-top:18px">No dishes match. Try another search.</div>'}
        <p class="muted" style="text-align:center;margin-top:22px">Powered by <strong>tableflow</strong></p>
      </main>
    </div>
    ${n ? `<div class="cartbar"><button class="cart" id="cartbar"><span>${n} item${n > 1 ? 's' : ''} · ${rs(total)}</span><span>View cart →</span></button></div>` : ''}`;
    const search = document.getElementById('search');
    let searchTimer = null;
    search.oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { searchQ = search.value.trim().toLowerCase(); const pos = search.selectionStart; render(); const s2 = document.getElementById('search'); if (s2) { s2.focus(); s2.setSelectionRange(pos, pos); } }, 180); };
    app.querySelectorAll('[data-cat]').forEach((b) => b.onclick = () => { activeCat = b.dataset.cat; render(); });
    document.getElementById('chipAll').onclick = () => { vegOnly = false; render(); };
    document.getElementById('chipVeg').onclick = () => { vegOnly = true; render(); };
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
      const tok = localStorage.getItem(lastOrderKey + '_token') || ''; const o = await api('/api/order-status/' + id + (tok ? '?t=' + encodeURIComponent(tok) : ''));
      box.innerHTML = `<div class="card"><div class="spread"><strong>Your order #${o.id} · ${esc(o.tableLabel)}</strong>${statusBadge(o.status)}</div>
        <div class="muted">${o.items.map((i) => esc(i.name) + ' × ' + i.qty).join(', ')} · ${rs(o.total)}</div>
        ${o.status === 'Rejected' ? `<div class="error">Sorry, this order was rejected: ${esc(o.rejectReason)}</div>` : ''}
        <a href="/order/${o.id}">Track order →</a></div>`;
    } catch {}
  }
  function showCart() {
    const { total } = cartCount();
    const idempotencyKey = 'ord-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.innerHTML = `<div class="panel">
      <div class="spread"><h2>Your cart · ${esc(data.table.label)}</h2><button class="btn secondary small" id="closeCart">Close</button></div>
      ${[...cart].map(([id, qty]) => { const i = data.items.find((x) => x.id === id); return `<div class="spread" style="padding:10px 0;border-bottom:1px solid #eee"><span>${esc(i.name)} × ${qty}</span><strong>${rs(i.price * qty)}</strong></div>`; }).join('')}
      <div class="spread" style="padding:12px 0"><strong>Total</strong><strong>${rs(total)}</strong></div>
      <label>Note for kitchen (optional)</label>
      <textarea id="note" rows="2" placeholder="Less spicy, no onion…"></textarea>
      <div id="cartErr"></div>
      <button class="btn" id="placeOrder" style="width:100%;padding:15px;font-size:14.5px">Place order</button>
    </div>`;
    document.body.appendChild(sheet);
    sheet.querySelector('#closeCart').onclick = () => sheet.remove();
    sheet.onclick = (e) => { if (e.target === sheet) sheet.remove(); };
    sheet.querySelector('#placeOrder').onclick = async (e) => {
      e.target.disabled = true; e.target.textContent = 'Placing order…';
      try {
        const out = await api('/api/order', {
          slug, code, deviceId, idempotencyKey,
          note: sheet.querySelector('#note').value,
          items: [...cart].map(([itemId, qty]) => ({ itemId, qty })),
        });
        localStorage.setItem(lastOrderKey, out.orderId); if (out.statusToken) localStorage.setItem(lastOrderKey + '_token', out.statusToken);
        // Order placed: empty the cart completely (state + drawer + cart bar)
        // BEFORE leaving, so Back/menu never shows the ordered items again.
        // On failure (catch below) the cart is left untouched for retry.
        cart.clear();
        try { sessionStorage.removeItem(`qr_cart_${slug}_${code}`); localStorage.removeItem(`qr_cart_${slug}_${code}`); } catch {}
        sheet.remove();
        render();
        location.href = '/order/' + out.orderId + (out.statusToken ? '?t=' + encodeURIComponent(out.statusToken) : '');
      } catch (err) {
        sheet.querySelector('#cartErr').innerHTML = `<div class="error">${esc(err.message)}</div>`;
        e.target.disabled = false; e.target.textContent = 'Place order';
      }
    };
  }
  render();
  // Background refresh of the cached menu: swap in fresh data only if it
  // actually changed and the customer is not mid-cart/mid-search.
  if (cached && data === cached.data) {
    freshP.then((d) => {
      if (JSON.stringify(d) === JSON.stringify(data)) return;
      if (document.querySelector('.sheet') || searchQ) return;
      data = d;
      cats = [...new Set(data.items.map((i) => i.category))];
      render();
    }).catch(() => {});
  }
}

async function orderStatusPage(id) {
  async function render() {
    try {
      const tok = new URLSearchParams(location.search).get('t') || '';
      const o = await api('/api/order-status/' + id + (tok ? '?t=' + encodeURIComponent(tok) : ''));
      const steps = ['Placed', 'Confirmed', 'Preparing', 'Ready', 'Served'];
      const idx = steps.indexOf(o.status);
      app.innerHTML = `<div class="cust fade"><div class="cust-head"><div class="kicker">Welcome to</div><div class="name">${esc(o.restaurant)}</div></div><main>
        <div class="card" style="text-align:center">
          ${o.status === 'Rejected' ? '<div class="success-check" style="background:var(--red)">!</div>' : '<div class="success-check">✓</div>'}
          <h2>${o.status === 'Rejected' ? 'Order rejected' : 'Order placed!'}</h2>
          <p style="margin:8px 0">Order <strong>#${o.id}</strong> · ${esc(o.tableLabel)} · ${rs(o.total)}</p>
          ${o.status === 'Rejected' ? `<div class="error">Reason: ${esc(o.rejectReason)}</div>`
            : `<div class="steps">${steps.map((s, i) => `<div class="${i <= idx ? 'done' : ''}"><div class="dot"></div>${s}</div>`).join('')}</div>
               <p class="muted">Status updates automatically. You can keep this page open.</p>`}
          ${o.items.map((i) => `<div class="line"><span>${esc(i.name)} × ${i.qty}</span><strong>${rs(i.price * i.qty)}</strong></div>`).join('')}
          <p class="muted" style="margin-top:16px">Powered by <strong>tableflow</strong></p>
        </div></main></div>`;
      if (['Served', 'Rejected'].includes(o.status)) stopPoll();
    } catch (e) {
      app.innerHTML = topbar('Order', '') + `<div class="wrap"><div class="error">${esc(e.message)}</div></div>`;
      stopPoll();
    }
  }
  await render();
  startPoll(render, 4000);
}

/* ---------------- JOIN / OWNER ---------------- */
function joinPage() {
  app.innerHTML = authShell('Create your account', 'Add your restaurant', `
    <div id="err"></div>
    <label>Restaurant name</label><input id="restaurantName">
    <label>Your name</label><input id="ownerName">
    <label>Mobile number (10 digit)</label><input id="mobile" inputmode="numeric" maxlength="10">
    <label>Password (10+ characters, bada+chhota letter aur number)</label><input id="password" type="password">
    <button class="btn" id="go" style="width:100%;padding:14px">Create account</button>
    <p class="muted" style="margin-top:14px">Already registered? <a href="/owner">Owner login</a></p>
    <p class="muted" style="margin-top:6px">After signup, your restaurant stays inactive until your subscription is activated by us.</p>`);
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
// Login with MFA step: if server asks for a code, reveal the code field and retry.
async function loginWithMfa(path, payload, errBoxId) {
  try { await api(path, payload); return true; }
  catch (e) {
    if (e.data && e.data.mfaRequired) {
      const box = document.getElementById(errBoxId);
      box.innerHTML = `<div class="error">${esc(e.message)}</div>
        <label>Authenticator code (6 digit) ya recovery code</label><input id="mfaCode" inputmode="numeric" autocomplete="one-time-code">`;
      const code = prompt('Authenticator app ka 6-digit code dalo:');
      if (!code) return false;
      await api(path, { ...payload, mfaCode: code.trim() });
      return true;
    }
    throw e;
  }
}
// MFA + change-password panel (owner / super admin)
async function securityPanelHtml() {
  let st = { enabled: false };
  try { st = await api('/api/mfa/status'); } catch {}
  return `<div class="panel"><div class="panelhead"><h2>Security — MFA & password</h2>
    <span class="badge ${st.enabled ? 'green' : 'amber'}">${st.enabled ? 'MFA ON' : 'MFA OFF'}</span></div>
    <div id="secErr"></div><div id="mfaBox"></div>
    ${st.enabled
      ? '<button class="btn danger small" id="mfaDisable">MFA band karo</button>'
      : '<p class="muted">Authenticator app (Google Authenticator/Authy) se extra lock lagao. Login par password ke baad 6-digit code lagega.</p><button class="btn small" id="mfaSetup">MFA setup karo</button>'}
    <hr style="margin:16px 0;border:0;border-top:1px solid #eee">
    <label>Current password</label><input id="curPw" type="password">
    <label>Naya password (10+ characters, bada+chhota letter aur number)</label><input id="newPw" type="password">
    <button class="btn secondary small" id="changePw">Password badlo (sab jagah logout hoga)</button>
  </div>`;
}
function wireSecurityPanel() {
  const err = (m) => { const b = document.getElementById('secErr'); if (b) b.innerHTML = `<div class="error">${esc(m)}</div>`; };
  const setup = document.getElementById('mfaSetup');
  if (setup) setup.onclick = async () => {
    try {
      const out = await api('/api/mfa/setup', {});
      document.getElementById('mfaBox').innerHTML = `
        <p class="muted">Authenticator app me ye QR scan karo, ya secret manually dalo. Secret sirf abhi dikhega.</p>
        <img src="${out.qr}" style="width:200px;border:1px solid #eee;border-radius:12px">
        <p><strong>Secret:</strong> <code>${esc(out.secret)}</code></p>
        <label>App ka 6-digit code dalo</label><input id="mfaVerifyCode" inputmode="numeric">
        <button class="btn small" id="mfaVerify">Verify karke MFA ON karo</button>`;
      document.getElementById('mfaVerify').onclick = async () => {
        try {
          const done = await api('/api/mfa/verify', { code: v('mfaVerifyCode') });
          document.getElementById('mfaBox').innerHTML = `<div class="ok-msg">MFA ON ho gaya ✅ Recovery codes screenshot/note karke safe rakho — ye dobara nahi dikhenge:</div>
            <p style="font-family:monospace;line-height:1.9">${done.recoveryCodes.map(esc).join('<br>')}</p>`;
          toast('MFA ON');
        } catch (e) { err(e.message); }
      };
    } catch (e) { err(e.message); }
  };
  const dis = document.getElementById('mfaDisable');
  if (dis) dis.onclick = async () => {
    const password = prompt('Password dalo:'); if (!password) return;
    const code = prompt('Authenticator code dalo:'); if (!code) return;
    try { await api('/api/mfa/disable', { password, code }); toast('MFA band ho gaya'); route(); }
    catch (e) { err(e.message); }
  };
  const cp = document.getElementById('changePw');
  if (cp) cp.onclick = async () => {
    try {
      const out = await api('/api/change-password', { currentPassword: v('curPw'), newPassword: v('newPw') });
      alert(out.note); route();
    } catch (e) { err(e.message); }
  };
}

async function ownerPage() {
  const me = await api('/api/me');
  if (me.role !== 'owner') {
    app.innerHTML = authShell('Owner login', 'Restaurant admin panel', `
      <div id="err"></div>
      <label>Mobile number</label><input id="mobile" inputmode="numeric">
      <label>Password</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%;padding:14px">Login</button>
      <p class="muted" style="margin-top:14px">New restaurant? <a href="/join">Add your restaurant</a></p>`);
    document.getElementById('go').onclick = async () => {
      try { if (await loginWithMfa('/api/owner/login', { mobile: v('mobile'), password: v('password') }, 'err')) route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  const r = me.restaurant;
  ownerMe = me;
  // Simple phone-first owner dashboard: bottom nav with Items / Tables / Profile.
  // Overview, Orders and Kitchen-staff management live inside Profile.
  app.innerHTML = `
  <div class="topbar"><div class="wrap" style="max-width:860px">${brand}
    <div style="text-align:right"><strong>${esc(r.name)}</strong><div class="sub">Owner panel</div></div></div></div>
  <div class="wrap owner-wrap fade">
    ${!r.active ? `<div class="error">Your subscription is not active yet, so customers cannot place orders. Monthly price: ${rs(r.monthly_price)}${r.paid_until ? ' \u00b7 Paid until ' + esc(String(r.paid_until).slice(0, 10)) : ''}. Please contact customer support to activate.</div>`
      : `<div class="ok-msg">Subscription active \u00b7 ${rs(r.monthly_price)}/month${r.paid_until ? ' \u00b7 Paid until ' + esc(String(r.paid_until).slice(0, 10)) : ''}</div>`}
    <h1 id="ownerTitle" style="font-size:21px;font-weight:850;margin:14px 0 4px">Items</h1>
    <p class="muted" id="ownerSub" style="margin-bottom:14px">Items, prices, photos and stock.</p>
    <div id="tabBody"></div>
  </div>
  <nav class="bottom-nav" aria-label="Owner">
    <button data-tab="menu" class="on"><i>\u2637</i>Items</button>
    <button data-tab="tables"><i>\u25a6</i>Tables</button>
    <button data-tab="profile"><i>\u25ce</i>Profile</button>
  </nav>`;
  const titles = {
    menu: ['Items', 'Items, prices, photos and stock.'],
    tables: ['Tables', 'Add tables, download QR codes, edit table names. Renaming never changes the QR.'],
    profile: ['Profile', 'Account, orders, kitchen and support.'],
    overview: ['Overview', "Here's what's happening at your restaurant."],
    orders: ['Orders', 'All orders from your tables.'],
    kitchen: ['Kitchen staff', 'Create individual credentials for kitchen team members.'],
  };
  ownerGo = (tab) => {
    const navTab = ['menu', 'tables'].includes(tab) ? tab : 'profile';
    app.querySelectorAll('.bottom-nav [data-tab]').forEach((x) => x.classList.toggle('on', x.dataset.tab === navTab));
    document.getElementById('ownerTitle').textContent = titles[tab][0];
    document.getElementById('ownerSub').textContent = titles[tab][1];
    stopPoll(); ownerTab(tab);
    window.scrollTo({ top: 0 });
  };
  app.querySelectorAll('.bottom-nav [data-tab]').forEach((b) => b.onclick = () => ownerGo(b.dataset.tab));
  ownerGo('menu');
}

async function ownerTab(tab) {
  const box = document.getElementById('tabBody');
  box.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  const backBtn = '<button class="btn secondary small" data-back style="margin-bottom:12px">← Profile</button>';
  const wireBack = () => { const b = box.querySelector('[data-back]'); if (b) b.onclick = () => ownerGo('profile'); };
  if (tab === 'profile') {
    const r = (ownerMe && ownerMe.restaurant) || {};
    box.innerHTML = `
    <div class="panel">
      <div class="spread"><div><h2 style="font-size:18px">${esc(r.name || 'Restaurant')}</h2>
      <div class="muted">${esc(r.owner_name || 'Restaurant Owner')}${r.mobile ? ' · ' + esc(r.mobile) : ''}</div></div>
      <span class="badge ${r.active ? 'green' : 'red'}">${r.active ? 'Subscription active' : 'Subscription inactive'}</span></div>
      <div class="muted" style="margin-top:8px">${rs(r.monthly_price)}/month${r.paid_until ? ' · Paid until ' + esc(String(r.paid_until).slice(0, 10)) : ''}</div>
    </div>
    <div class="panel profile-list">
      <button data-go="orders"><span>▤ Orders</span><span>›</span></button>
      <button data-go="overview"><span>▦ Overview &amp; stats</span><span>›</span></button>
      <a href="/kitchen"><span>♙ Kitchen Login</span><span>›</span></a>
      <button data-go="kitchen"><span>♙ Kitchen staff logins</span><span>›</span></button>
      <button id="supportBtn"><span>☎ Contact Customer Support</span><span>›</span></button>
      <div id="supportBox" class="hidden" style="padding:12px 4px">
        <p class="muted">Koi dikkat ho — subscription activate/renew, QR ya order ki problem — to Tableflow customer support se sampark karo. Support ka number/email yahan jald add hoga; tab tak jis number se aapne Tableflow liya tha, usi par message kar dein.</p>
      </div>
      <button id="logoutBtn" class="danger-text"><span>⎋ Logout</span><span>›</span></button>
    </div>`;
    box.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => ownerGo(b.dataset.go));
    document.getElementById('supportBtn').onclick = () => document.getElementById('supportBox').classList.toggle('hidden');
    document.getElementById('logoutBtn').onclick = async () => { await api('/api/logout', {}); ownerMe = null; route(); };
    box.insertAdjacentHTML('beforeend', await securityPanelHtml());
    wireSecurityPanel();
  }
  if (tab === 'overview') {
    const [{ orders }, { items }] = await Promise.all([api('/api/owner/orders'), api('/api/owner/menu')]);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const todayOrders = orders.filter((o) => new Date(o.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === today);
    const revenue = todayOrders.filter((o) => o.status !== 'Rejected').reduce((sum, o) => sum + Number(o.total), 0);
    const avg = todayOrders.length ? Math.round(revenue / todayOrders.length) : 0;
    const activeNow = orders.filter((o) => !['Served', 'Rejected'].includes(o.status)).length;
    box.innerHTML = backBtn + `
    <div class="stats">
      <div class="stat"><small>Today's orders</small><strong>${todayOrders.length}</strong><span class="trend">Live overview</span></div>
      <div class="stat"><small>Today's revenue</small><strong>${rs(revenue)}</strong><span class="trend">Excluding rejected</span></div>
      <div class="stat"><small>Average order value</small><strong>${rs(avg)}</strong><span class="trend">Across today's orders</span></div>
      <div class="stat"><small>Active orders now</small><strong>${activeNow}</strong><span class="trend">${items.length} menu items</span></div>
    </div>
    <div class="grid2">
      <div class="panel"><div class="panelhead"><h2>Recent orders</h2></div>
        ${orders.length ? `<div class="scroll"><table class="list"><tr><th>Order</th><th>Table</th><th>Amount</th><th>Status</th></tr>
        ${orders.slice(0, 8).map((o) => `<tr><td><strong>#${o.id}</strong></td><td>${esc(o.table_label)}</td><td>${rs(o.total)}</td><td>${statusBadge(o.status)}</td></tr>`).join('')}</table></div>`
        : '<p class="muted">No orders yet. Share your table QR codes to get started.</p>'}
      </div>
      <div class="panel"><div class="panelhead"><h2>Quick actions</h2></div>
        <div class="quick">
          <button data-go="menu">＋ Add menu item<span>Create a dish</span></button>
          <button data-go="tables">▦ Manage tables<span>Tables and QR</span></button>
          <button data-go="kitchen">♙ Add kitchen staff<span>Create login</span></button>
          <button data-go="orders">▤ View orders<span>Order activity</span></button>
        </div>
      </div>
    </div>`;
    box.insertAdjacentHTML('beforeend', await securityPanelHtml());
    wireSecurityPanel();
    wireBack();
    box.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => ownerGo(b.dataset.go));
  }
  if (tab === 'orders') {
    const render = async () => {
      const { orders } = await api('/api/owner/orders');
      box.innerHTML = backBtn + (orders.length ? '<div class="orders-grid">' + orders.map((o) => orderCard(o)).join('') + '</div>' : '<div class="empty">No orders yet.</div>'); wireBack();
    };
    await render(); wireBack(); startPoll(render, 6000);
  }
  if (tab === 'menu') {
    const { items } = await api('/api/owner/menu');
    box.innerHTML = `
    <div class="panel"><div class="panelhead"><h2>Add / edit item</h2></div><div id="err"></div>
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
    <div class="panel"><div class="panelhead"><h2>Menu items</h2><span class="muted">${items.length} items</span></div>
    <div class="scroll"><table class="list"><tr><th>Item</th><th>Category</th><th>Price</th><th>Available qty</th><th>Visibility</th><th></th></tr>
    ${items.map((i) => `<tr><td><span class="veg-dot ${Number(i.veg) ? '' : 'nonveg'}"></span><strong>${esc(i.name)}</strong></td><td>${esc(i.category)}</td><td>${rs(i.price)}</td><td>${i.stock}</td>
      <td>${Number(i.stock) > 0 ? '<span class="badge green">Available</span>' : '<span class="badge red">Sold out</span>'}</td>
      <td><span class="row"><button class="btn secondary small" data-edit="${i.id}">Edit</button><button class="btn danger small" data-del="${i.id}">Delete</button></span></td></tr>`).join('')}
    </table></div></div>`;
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
    <div class="panel"><div class="panelhead"><h2>Add table</h2></div><div class="row"><input id="newTable" placeholder="Table 7 / Window Seat" style="flex:1;margin:0">
      <button class="btn" id="addTable">Add</button></div></div>
    <div class="cards">${tables.map((t) => `<div class="mini" style="text-align:center">
      <img class="qr-img" src="${t.qr}" alt="QR for ${esc(t.label)}">
      <label style="text-align:left">Table name</label>
      <div class="row" style="flex-wrap:nowrap"><input data-tname="${t.id}" value="${esc(t.label)}" style="margin:0;flex:1;min-width:0">
        <button class="btn secondary small" data-rename="${t.id}">Save name</button></div>
      <div class="muted" style="word-break:break-all;margin-top:8px">${esc(t.link)}</div>
      <div class="row" style="justify-content:center;margin-top:10px">
        <a class="btn small" href="${t.qr}" download="${esc(t.label)}-QR.png">Download QR</a>
        <button class="btn secondary small" data-regen="${t.id}">New QR code</button>
        <button class="btn danger small" data-delt="${t.id}">Delete</button>
      </div></div>`).join('')}</div>`;
    document.getElementById('addTable').onclick = async () => {
      try { await api('/api/owner/tables/save', { label: v('newTable') }); ownerTab('tables'); }
      catch (e) { toast(e.message); }
    };
    box.querySelectorAll('[data-rename]').forEach((b) => b.onclick = () => withBusy(b, async () => {
      // Rename only changes the display label; the permanent table code and
      // printed QR link stay exactly the same (server keeps code on rename).
      const input = box.querySelector(`[data-tname="${b.dataset.rename}"]`);
      const label = input ? input.value.trim() : '';
      if (!label) return toast('Table name khaali nahi ho sakta');
      try { await api('/api/owner/tables/save', { id: Number(b.dataset.rename), label }); toast('Table name saved — QR wahi purana chalega'); ownerTab('tables'); }
      catch (e) { toast(e.message); }
    }));
    box.querySelectorAll('[data-regen]').forEach((b) => b.onclick = async () => {
      if (!confirm('Naya QR code banega aur purana printed QR turant band ho jayega. Naya QR print karke table par lagana padega. Pakka?')) return;
      try { const out = await api('/api/owner/tables/regenerate', { id: Number(b.dataset.regen) }); toast(out.note); ownerTab('tables'); }
      catch (e) { toast(e.message); }
    });
    box.querySelectorAll('[data-delt]').forEach((b) => b.onclick = async () => {
      if (!confirm('Delete this table? Its printed QR will stop working.')) return;
      await api('/api/owner/tables/delete', { id: Number(b.dataset.delt) }); ownerTab('tables');
    });
  }
  if (tab === 'kitchen') {
    const { users } = await api('/api/owner/kitchen-users');
    box.innerHTML = backBtn + `
    <div class="panel"><div class="panelhead"><h2>Create kitchen login</h2></div><div id="err"></div>
      <label>Username</label><input id="kuser">
      <label>Password (8+ characters, bada+chhota letter aur number)</label><input id="kpass">
      <button class="btn" id="addK">Create login</button></div>
    <div class="panel"><div class="panelhead"><h2>Kitchen staff accounts</h2></div>
    ${users.length ? `<div class="scroll"><table class="list"><tr><th>Staff member</th><th>Username</th><th>Role</th><th>Account</th><th></th></tr>
    ${users.map((u) => `<tr><td><strong>${esc(u.username)}</strong></td><td>${esc(u.username)}</td><td>Kitchen</td><td>${Number(u.is_active) ? '<span class="badge green">Active</span>' : '<span class="badge red">Suspended</span>'}</td>
      <td><span class="row"><button class="btn secondary small" data-togglek="${u.id}">${Number(u.is_active) ? 'Suspend' : 'Activate'}</button><button class="btn secondary small" data-reset="${u.id}">Reset password</button>
      <button class="btn danger small" data-delk="${u.id}">Delete</button></span></td></tr>`).join('')}</table></div>`
    : '<p class="muted">No kitchen logins yet.</p>'}</div>`;
    wireBack();
    document.getElementById('addK').onclick = async () => {
      try { await api('/api/owner/kitchen-users/save', { username: v('kuser'), password: v('kpass') }); toast('Kitchen login created'); ownerTab('kitchen'); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    box.querySelectorAll('[data-togglek]').forEach((b) => b.onclick = () => withBusy(b, async () => {
      try { await api('/api/owner/kitchen-users/toggle', { id: Number(b.dataset.togglek) }); ownerTab('kitchen'); }
      catch (e) { toast(e.message); }
    }));
    box.querySelectorAll('[data-reset]').forEach((b) => b.onclick = async () => {
      const password = prompt('New password (8+ characters, bada+chhota letter aur number):');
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
    app.innerHTML = authShell('Kitchen login', 'Kitchen portal', `
      <div id="err"></div>
      <label>Username</label><input id="username">
      <label>Password</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%;padding:14px">Login</button>`);
    document.getElementById('go').onclick = async () => {
      try { if (await loginWithMfa('/api/kitchen/login', { username: v('username'), password: v('password') }, 'err')) route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  let soundOn = false, knownIds = new Set(), firstLoad = true, kFilter = 'All';
  app.innerHTML = shell({
    restLabel: me.restaurant.name,
    nav: '<button class="nav active">▦ Orders</button>',
    profileName: me.username || 'Kitchen Staff', profileSub: 'Kitchen portal',
    crumb: 'Kitchen', title: 'Kitchen orders', sub: 'Review incoming orders and keep service moving.',
    right: '<span class="live-pill">● LIVE BOARD</span><button class="btn secondary small" id="soundBtn">Enable sound</button><button class="btn secondary small" id="logout">Logout</button>',
    body: '<div id="kstats"></div><div class="tabs" id="kTabs"></div><div id="orders"></div>',
  });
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
      const count = (st) => orders.filter((o) => o.status === st).length;
      document.getElementById('kstats').innerHTML = `<div class="stats three">
        <div class="stat"><small>New orders</small><strong>${count('Placed')}</strong></div>
        <div class="stat"><small>Preparing</small><strong>${count('Confirmed') + count('Preparing')}</strong></div>
        <div class="stat"><small>Ready to serve</small><strong>${count('Ready')}</strong></div></div>`;
      const filters = ['All', 'Placed', 'Preparing', 'Ready'];
      const filterLabel = { All: 'All orders', Placed: 'New', Preparing: 'Preparing', Ready: 'Ready' };
      document.getElementById('kTabs').innerHTML = filters.map((f) =>
        `<button data-kfilter="${f}" class="${kFilter === f ? 'on' : ''}">${filterLabel[f]}</button>`).join('');
      app.querySelectorAll('[data-kfilter]').forEach((b) => b.onclick = () => { kFilter = b.dataset.kfilter; render(); });
      const shown = orders.filter((o) => kFilter === 'All' || o.status === kFilter || (kFilter === 'Preparing' && o.status === 'Confirmed'));
      document.getElementById('orders').innerHTML = shown.length ? '<div class="orders-grid">' + shown.map((o) => {
        const next = nextBtn[o.status];
        return orderCard(o, `<div class="actions">
          ${next ? `<button class="btn ${next[0] === 'Served' ? 'green' : 'dark'} small" data-status="${next[0]}" data-id="${o.id}">${next[1]}</button>` : ''}
          ${o.status === 'Placed' ? `<button class="btn danger small" data-reject="${o.id}">Reject</button>` : ''}
        </div>`);
      }).join('') + '</div>' : '<div class="empty">No active orders here. New orders will appear automatically.</div>';
      app.querySelectorAll('[data-status]').forEach((b) => b.onclick = () => withBusy(b, async () => {
        try { await api('/api/kitchen/order-status', { orderId: Number(b.dataset.id), status: b.dataset.status }); toast('Order updated'); }
        catch (e) { toast(e.message); }
        await render(); // reconcile with server truth either way
      }));
      app.querySelectorAll('[data-reject]').forEach((b) => b.onclick = async () => {
        const reason = prompt('Reason for rejecting (customer will see this):', 'Item finished');
        if (reason === null) return;
        await withBusy(b, async () => { try { await api('/api/kitchen/order-status', { orderId: Number(b.dataset.reject), status: 'Rejected', reason }); } catch (e) { toast(e.message); } await render(); });
      });
    } catch (e) {
      document.getElementById('offline').classList.remove('hidden');
    }
  }
  await render();
  startPoll(render, 4000);
}

/* ---------------- SUPER ADMIN ---------------- */
async function superPage() {
  const st = await api('/api/superadmin/status');
  if (st.setupNeeded) {
    app.innerHTML = authShell('Create your Super Admin account', 'One-time setup — system owner only', `
      <p class="muted" style="margin-bottom:12px">This can be done only once. Do it now, before sharing any link.</p><div id="err"></div>
      <label>Username</label><input id="username">
      <label>Password (10+ characters, bada+chhota letter aur number)</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%;padding:14px">Create account</button>`);
    document.getElementById('go').onclick = async () => {
      try { await api('/api/superadmin/setup', { username: v('username'), password: v('password') }); route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  if (!st.loggedIn) {
    app.innerHTML = authShell('Super Admin login', 'System owner dashboard', `
      <div id="err"></div>
      <label>Username</label><input id="username">
      <label>Password</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%;padding:14px">Login</button>`);
    document.getElementById('go').onclick = async () => {
      try { if (await loginWithMfa('/api/superadmin/login', { username: v('username'), password: v('password') }, 'err')) route(); }
      catch (e) { document.getElementById('err').innerHTML = `<div class="error">${esc(e.message)}</div>`; }
    };
    return;
  }
  const data = await api('/api/superadmin/restaurants');
  const totalCollected = data.restaurants.reduce((s, r) => s + r.collected, 0);
  app.innerHTML = shell({
    restLabel: 'System owner',
    nav: '<button class="nav active">▦ Restaurants</button>',
    profileName: 'Super Admin', profileSub: 'Owner account',
    crumb: 'Super Admin', title: 'Super Admin Dashboard', sub: 'All restaurants · subscriptions · owner link',
    right: '<button class="btn secondary small" id="logout">Logout</button>',
    body: `
    <div class="stats">
      <div class="stat"><small>Restaurants</small><strong>${data.restaurants.length}</strong><span class="trend">Total registered</span></div>
      <div class="stat"><small>Active subscriptions</small><strong>${data.restaurants.filter((r) => r.active).length}</strong><span class="trend">Ordering open</span></div>
      <div class="stat"><small>Total orders</small><strong>${data.restaurants.reduce((sum, r) => sum + r.orderCount, 0)}</strong><span class="trend">All restaurants</span></div>
      <div class="stat"><small>Collected</small><strong>${rs(totalCollected)}</strong><span class="trend">Subscription payments</span></div>
    </div>
    <div class="panel"><div class="panelhead"><h2>Restaurant owner signup link</h2></div>
      <p class="muted" style="margin:6px 0">Ye link restaurant owners ko bhejo. Isse woh apna restaurant add karke QR banayenge aur admin/kitchen khud handle karenge.</p>
      <div class="row"><input id="joinLink" value="${esc(data.joinLink)}" readonly style="flex:1;margin:0">
      <button class="btn" id="copyLink">Copy link</button></div>
    </div>
    <div class="panel spread"><span><strong>${data.restaurants.length}</strong> restaurants · <strong>${data.restaurants.filter((r) => r.active).length}</strong> active · Collected <strong>${rs(totalCollected)}</strong></span>
      <span class="row"><label>Default price for new restaurants (₹/month)</label>
      <input id="defaultPrice" type="number" value="${data.defaultPrice}" style="width:110px;margin:0">
      <button class="btn small" id="saveDefault">Save</button></span>
    </div>
    <div id="superSecurity"></div>
    <div class="panel"><div class="panelhead"><h2>Security events</h2><button class="btn secondary small" id="loadEvents">Load recent events</button></div>
      <div id="secEvents"><p class="muted">Failed logins, lockouts, price/subscription/staff changes, QR regeneration — sab yahan record hota hai.</p></div>
    </div>
    ${data.restaurants.map((r) => `<div class="panel">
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
    `,
  });
  document.getElementById('logout').onclick = async () => { await api('/api/logout', {}); route(); };
  document.getElementById('superSecurity').innerHTML = await securityPanelHtml();
  wireSecurityPanel();
  document.getElementById('loadEvents').onclick = async () => {
    const { events } = await api('/api/superadmin/security-events?limit=100');
    document.getElementById('secEvents').innerHTML = events.length
      ? `<div class="scroll"><table class="list"><tr><th>Time</th><th>Event</th><th>Who</th><th>Detail</th><th>IP</th></tr>
         ${events.map((e) => `<tr><td>${fmtTime(e.created_at)}</td><td><strong>${esc(e.event)}</strong></td><td>${esc(e.actor_role)} ${esc(e.actor_id)}</td><td>${esc(e.detail)}</td><td>${esc(e.ip)}</td></tr>`).join('')}</table></div>`
      : '<p class="muted">Abhi koi event nahi.</p>';
  };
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
      <hr style="margin:14px 0;border:0;border-top:1px solid #eee">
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
  app.innerHTML = topbar('Tableflow', '') + '<div class="wrap"><div class="error">Page not found.</div></div>';
}
route();
