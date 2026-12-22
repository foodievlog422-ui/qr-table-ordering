const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rs = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const fmtTime = (t) => { try { return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); } catch { return t; } };
let ownerMe = null; // logged-in owner info for the Profile tab
let ownerGo = null; // switch owner bottom-nav tab (set by ownerPage)
// Page cleanup registry (closes SSE EventSources on in-app navigation).
let cleanups = [];
function onCleanup(fn) { cleanups.push(fn); }
function runCleanups() { const list = cleanups; cleanups = []; list.forEach((fn) => { try { fn(); } catch {} }); }
const ASSET_V = '20261222e';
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
window.addEventListener('offline', () => {
  const el = document.getElementById('offline');
  el.textContent = 'Internet needed to order';
  el.classList.remove('hidden');
  window.dispatchEvent(new Event('tf-offline'));
});
window.addEventListener('online', () => {
  document.getElementById('offline').classList.add('hidden');
  // Never auto-send anything on reconnect; pages only refresh their UI.
  window.dispatchEvent(new Event('tf-online'));
});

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


/* ---------------- ROUTER ---------------- */
// Customer pages download only core+customer code; staff portals lazy-load
// staff.js. Service worker registers on public/customer pages only.
const loadedScripts = {};
function loadScript(src) {
  if (!loadedScripts[src]) {
    loadedScripts[src] = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src; el.onload = resolve; el.onerror = reject;
      document.body.appendChild(el);
    });
  }
  return loadedScripts[src];
}
async function route() {
  runCleanups();
  const path = location.pathname;
  let m;
  const isStaff = ['/join', '/owner', '/kitchen', '/superadmin'].includes(path);
  if (!isStaff && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  try {
    await loadScript((isStaff ? '/staff.js?v=' : '/customer.js?v=') + ASSET_V);
  } catch {
    app.innerHTML = topbar('Tableflow', '') + '<div class="wrap"><div class="error">Internet needed to order. Please reconnect and reload.</div></div>';
    return;
  }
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
