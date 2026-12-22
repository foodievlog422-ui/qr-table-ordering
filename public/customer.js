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
  // Browsing is cache-first: last menu renders instantly from localStorage,
  // then a tiny pointer check (CDN-cached) fetches a newer versioned menu
  // JSON only if the owner published one. Works offline after first visit.
  const menuCacheKey = `qr_menu_${slug}_${code}`;
  const cartKey = `qr_cart_${slug}_${code}`;
  const lastOrderKey = `qr_last_order_${slug}_${code}`;
  const deviceId = localStorage.getItem('qr_device') || (() => { const id = Math.random().toString(36).slice(2); localStorage.setItem('qr_device', id); return id; })();

  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(menuCacheKey) || 'null'); } catch {}
  let data = cached && cached.menu && cached.pointer
    ? { restaurant: cached.pointer.restaurant, table: cached.pointer.table, open: cached.pointer.open, items: cached.menu.items, menuVersion: cached.menu.version }
    : null;

  async function fetchFreshMenu() {
    const pointer = await api(`/api/menu/${encodeURIComponent(slug)}/${encodeURIComponent(code)}`);
    let menu = cached && cached.menu && cached.menu.version === pointer.menuVersion ? cached.menu : null;
    if (!menu) menu = await api(pointer.menuUrl);
    const entry = { pointer, menu, at: Date.now() };
    try { localStorage.setItem(menuCacheKey, JSON.stringify(entry)); } catch {}
    cached = entry;
    return { restaurant: pointer.restaurant, table: pointer.table, open: pointer.open, items: menu.items, menuVersion: menu.version };
  }

  if (!data) {
    app.innerHTML = `<div class="cust fade"><div class="cust-head">
      <div class="kicker">Welcome to</div><div class="name">Menu load ho raha hai…</div></div>
      <main>${'<div class="skel"></div>'.repeat(4)}
      <p class="muted" style="text-align:center">Powered by <strong>tableflow</strong></p></main></div>`;
    try { data = await fetchFreshMenu(); }
    catch (e) {
      const msg = !navigator.onLine ? 'Internet needed to order. Pehli baar menu kholne ke liye internet chahiye.' : e.message;
      app.innerHTML = topbar('Tableflow', '') + `<div class="wrap"><div class="error">${esc(msg)}</div></div>`;
      return;
    }
  }

  /* Cart in localStorage: survives reload/offline, zero API calls.
     Idempotency key is tied to the cart contents: retries/double-taps with
     the same cart reuse it; editing the cart makes a new key. */
  const cart = new Map();
  let cartNote = '';
  let idemKey = null;
  try {
    const saved = JSON.parse(localStorage.getItem(cartKey) || 'null');
    if (saved && saved.items) {
      for (const [id, qty] of Object.entries(saved.items)) {
        if (data.items.some((i) => i.id === Number(id)) && Number(qty) > 0) cart.set(Number(id), Math.min(20, Number(qty)));
      }
      cartNote = String(saved.note || '');
      // Server now requires a valid key; a stale/tampered saved key is
      // dropped so saveCart() mints a fresh valid one before ordering.
      idemKey = typeof saved.key === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(saved.key) ? saved.key : null;
    }
  } catch {}
  const cartSig = () => [...cart].sort((a, b) => a[0] - b[0]).map(([id, q]) => id + 'x' + q).join(',');
  let lastSig = cartSig();
  function saveCart() {
    const sig = cartSig();
    if (sig !== lastSig) { idemKey = null; lastSig = sig; }
    if (!cart.size) { idemKey = null; try { localStorage.removeItem(cartKey); } catch {} return; }
    if (!idemKey) idemKey = 'ord-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    try {
      localStorage.setItem(cartKey, JSON.stringify({
        items: Object.fromEntries(cart), note: cartNote, key: idemKey, menuVersion: data.menuVersion,
      }));
    } catch {}
  }
  saveCart();

  let cats = [...new Set(data.items.map((i) => i.category))];
  const catEmoji = (c) => /burger/i.test(c) ? '🍔' : /pizza/i.test(c) ? '🍕' : /biryani|rice/i.test(c) ? '🍛' : /south|dosa/i.test(c) ? '🥞' : /chinese|noodle/i.test(c) ? '🍜' : /beverage|drink|coffee/i.test(c) ? '🥤' : /dessert|sweet/i.test(c) ? '🍰' : /bread|naan/i.test(c) ? '🫓' : /starter/i.test(c) ? '🍢' : '🍽️';
  let activeCat = 'All', vegOnly = false, searchQ = '';
  let lastOrderLoaded = false;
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
        ${i.photo_url ? `<img class="pic" loading="lazy" decoding="async" src="${esc(i.photo_url)}" alt="${esc(i.name)}">` : '<div class="pic" style="width:116px;height:100px;border-radius:12px;background:#f4eee9;display:grid;place-items:center;font-size:34px">🍽️</div>'}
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
        ${!navigator.onLine ? `<div class="error">Internet needed to order. Menu dekh sakte ho, cart bhi bana sakte ho — order internet aane par hi jayega.</div>` : ''}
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
      cart.set(id, cur + 1); saveCart(); render();
      const q = document.getElementById('qty-' + id); if (q) q.classList.add('pop');
      toast(item.name + ' added to cart');
    });
    app.querySelectorAll('[data-dec]').forEach((b) => b.onclick = () => {
      const id = Number(b.dataset.dec); const cur = (cart.get(id) || 0) - 1;
      if (cur <= 0) cart.delete(id); else cart.set(id, cur);
      saveCart(); render();
    });
    const bar = document.getElementById('cartbar');
    if (bar) bar.onclick = showCart;
    if (!lastOrderLoaded) { lastOrderLoaded = true; showLastOrder(); }
    else if (lastOrderHtml) { const box = document.getElementById('lastOrder'); if (box) box.innerHTML = lastOrderHtml; }
  }
  let lastOrderHtml = '';
  async function showLastOrder() {
    const id = localStorage.getItem(lastOrderKey);
    if (!id) return;
    const tok = localStorage.getItem(lastOrderKey + '_token') || '';
    const paint = (o) => {
      lastOrderHtml = `<div class="card"><div class="spread"><strong>Your order #${o.id} · ${esc(o.tableLabel)}</strong>${statusBadge(o.status)}</div>
        <div class="muted">${o.items.map((i) => esc(i.name) + ' × ' + i.qty).join(', ')} · ${rs(o.total)}</div>
        ${o.status === 'Rejected' ? `<div class="error">Sorry, this order was rejected: ${esc(o.rejectReason)}</div>` : ''}
        <a href="/order/${o.id}${tok ? '?t=' + encodeURIComponent(tok) : ''}">Track order →</a></div>`;
      const box = document.getElementById('lastOrder');
      if (box) box.innerHTML = lastOrderHtml;
    };
    try {
      const o = await api('/api/order-status/' + id + (tok ? '?t=' + encodeURIComponent(tok) : ''));
      paint(o);
      if (!['Served', 'Rejected'].includes(o.status) && window.EventSource) {
        const es = new EventSource('/api/order-events/' + id + (tok ? '?t=' + encodeURIComponent(tok) : ''));
        es.addEventListener('status', (ev) => {
          try { const d = JSON.parse(ev.data); paint(d); if (['Served', 'Rejected'].includes(d.status)) es.close(); } catch {}
        });
        onCleanup(() => es.close());
      }
    } catch {}
  }
  function showCart() {
    document.querySelectorAll('.sheet').forEach((x) => x.remove());
    const { total } = cartCount();
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    const offline = !navigator.onLine;
    sheet.innerHTML = `<div class="panel">
      <div class="spread"><h2>Your cart · ${esc(data.table.label)}</h2><button class="btn secondary small" id="closeCart">Close</button></div>
      ${[...cart].map(([id, qty]) => { const i = data.items.find((x) => x.id === id); return i ? `<div class="spread" style="padding:10px 0;border-bottom:1px solid #eee"><span>${esc(i.name)} × ${qty}</span><strong>${rs(i.price * qty)}</strong></div>` : ''; }).join('')}
      <div class="spread" style="padding:12px 0"><strong>Total</strong><strong id="cartTotal">${rs(total)}</strong></div>
      <label>Note for kitchen (optional)</label>
      <textarea id="note" rows="2" placeholder="Less spicy, no onion…">${esc(cartNote)}</textarea>
      <div id="cartErr">${offline ? '<div class="error">Internet needed to order</div>' : ''}</div>
      <button class="btn" id="placeOrder" style="width:100%;padding:15px;font-size:14.5px" ${offline ? 'disabled' : ''}>${offline ? 'Internet needed to order' : 'Place order'}</button>
    </div>`;
    document.body.appendChild(sheet);
    const btn = sheet.querySelector('#placeOrder');
    const noteEl = sheet.querySelector('#note');
    noteEl.oninput = () => { cartNote = noteEl.value; saveCart(); };
    const syncOffline = () => {
      const off = !navigator.onLine;
      btn.disabled = off;
      btn.textContent = off ? 'Internet needed to order' : 'Place order';
      if (off) sheet.querySelector('#cartErr').innerHTML = '<div class="error">Internet needed to order</div>';
    };
    window.addEventListener('tf-offline', syncOffline);
    window.addEventListener('tf-online', syncOffline);
    const close = () => {
      window.removeEventListener('tf-offline', syncOffline);
      window.removeEventListener('tf-online', syncOffline);
      sheet.remove();
    };
    sheet.querySelector('#closeCart').onclick = close;
    sheet.onclick = (e) => { if (e.target === sheet) close(); };

    async function submit(confirmChanges) {
      if (!navigator.onLine) { syncOffline(); return; }
      btn.disabled = true; btn.textContent = 'Placing order…';
      saveCart(); // ensure idempotency key persisted before the one request
      try {
        const expectedPrices = {};
        for (const [id] of cart) { const i = data.items.find((x) => x.id === id); if (i) expectedPrices[id] = i.price; }
        const out = await api('/api/order', {
          slug, code, deviceId, idempotencyKey: idemKey,
          note: noteEl.value, expectedPrices, confirmChanges: !!confirmChanges,
          menuVersion: data.menuVersion,
          items: [...cart].map(([itemId, qty]) => ({ itemId, qty })),
        });
        localStorage.setItem(lastOrderKey, out.orderId); if (out.statusToken) localStorage.setItem(lastOrderKey + '_token', out.statusToken);
        // Order placed: empty cart everywhere (state + localStorage + UI).
        cart.clear(); cartNote = ''; idemKey = null; lastSig = '';
        try { localStorage.removeItem(cartKey); } catch {}
        close();
        render();
        location.href = '/order/' + out.orderId + (out.statusToken ? '?t=' + encodeURIComponent(out.statusToken) : '');
      } catch (err) {
        const d = err.data || {};
        if (d.needsConfirm && Array.isArray(d.changes)) return showChanges(d.changes);
        sheet.querySelector('#cartErr').innerHTML = `<div class="error">${esc(err.message)}</div>`;
        btn.disabled = false; btn.textContent = 'Place order';
      }
    }
    function showChanges(changes) {
      const nameOf = (c) => c.name || (data.items.find((i) => i.id === c.itemId) || {}).name || 'Item';
      const lines = changes.map((c) => {
        if (c.type === 'price') return `<div class="spread" style="padding:6px 0"><span>${esc(nameOf(c))}</span><span>${rs(c.oldPrice)} → <strong>${rs(c.newPrice)}</strong></span></div>`;
        if (c.type === 'insufficient') return `<div class="spread" style="padding:6px 0"><span>${esc(nameOf(c))}</span><span>Only ${c.available} left (you asked ${c.requested})</span></div>`;
        return `<div class="spread" style="padding:6px 0"><span>${esc(nameOf(c))}</span><span>No longer available</span></div>`;
      }).join('');
      const blocking = changes.some((c) => c.type !== 'price');
      // Apply new prices to what the customer sees before re-confirming.
      for (const c of changes) if (c.type === 'price') { const i = data.items.find((x) => x.id === c.itemId); if (i) i.price = c.newPrice; }
      const { total: newTotal } = cartCount();
      sheet.querySelector('#cartTotal').textContent = rs(newTotal);
      sheet.querySelector('#cartErr').innerHTML =
        `<div class="error">Menu just changed — please check and confirm again:</div>${lines}`;
      btn.disabled = false;
      if (blocking) {
        btn.textContent = 'Update cart';
        btn.onclick = () => {
          for (const c of changes) {
            if (c.type === 'unavailable') cart.delete(c.itemId);
            if (c.type === 'insufficient') { if (c.available > 0) cart.set(c.itemId, c.available); else cart.delete(c.itemId); }
          }
          saveCart(); close(); render();
          if (cart.size) showCart();
          toast('Cart updated — please place the order again');
        };
      } else {
        btn.textContent = `Confirm new total ${rs(newTotal)}`;
        btn.onclick = () => submit(true);
      }
    }
    btn.onclick = () => submit(false);
  }
  render();
  // Background version check: swap in a newer published menu if the owner
  // changed it; never disturb an open cart sheet or active search.
  if (navigator.onLine) {
    fetchFreshMenu().then((d) => {
      const changed = d.menuVersion !== data.menuVersion || d.open !== data.open || d.table.label !== data.table.label;
      data = d;
      cats = [...new Set(data.items.map((i) => i.category))];
      // Drop cart items that vanished from the new menu.
      let pruned = false;
      for (const id of [...cart.keys()]) if (!data.items.some((i) => i.id === id)) { cart.delete(id); pruned = true; }
      if (pruned) { saveCart(); toast('Menu updated — kuch items cart se hat gaye'); }
      if (changed && !document.querySelector('.sheet') && !searchQ) render();
      else if (changed) toast('Menu updated');
    }).catch(() => {});
  }
  const onNet = () => { if (!document.querySelector('.sheet')) render(); };
  window.addEventListener('tf-offline', onNet);
  window.addEventListener('tf-online', onNet);
  onCleanup(() => { window.removeEventListener('tf-offline', onNet); window.removeEventListener('tf-online', onNet); });
}

async function orderStatusPage(id) {
  const tok = new URLSearchParams(location.search).get('t') || '';
  function paint(o) {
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
  }
  let o;
  try {
    o = await api('/api/order-status/' + id + (tok ? '?t=' + encodeURIComponent(tok) : ''));
    paint(o);
  } catch (e) {
    app.innerHTML = topbar('Order', '') + `<div class="wrap"><div class="error">${esc(e.message)}</div></div>`;
    return;
  }
  // Realtime push (SSE) — no polling. EventSource auto-reconnects when the
  // server closes the stream at its time cap.
  if (!['Served', 'Rejected'].includes(o.status) && window.EventSource) {
    const es = new EventSource('/api/order-events/' + id + (tok ? '?t=' + encodeURIComponent(tok) : ''));
    es.addEventListener('status', (ev) => {
      try { const d = JSON.parse(ev.data); paint(d); if (['Served', 'Rejected'].includes(d.status)) es.close(); } catch {}
    });
    onCleanup(() => es.close());
  }
}
