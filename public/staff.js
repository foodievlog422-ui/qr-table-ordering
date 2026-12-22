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
    runCleanups(); ownerTab(tab);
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
    // Realtime push (SSE) — no polling.
    const paint = (orders) => {
      box.innerHTML = backBtn + (orders.length ? '<div class="orders-grid">' + orders.map((o) => orderCard(o)).join('') + '</div>' : '<div class="empty">No orders yet.</div>'); wireBack();
    };
    box.innerHTML = backBtn + '<div class="empty">Loading orders…</div>'; wireBack();
    if (window.EventSource) {
      const es = new EventSource('/api/kitchen/events?all=1');
      es.addEventListener('orders', (ev) => { try { paint(JSON.parse(ev.data).orders); } catch {} });
      onCleanup(() => es.close());
    } else {
      const { orders } = await api('/api/owner/orders'); paint(orders);
    }
  }
  if (tab === 'menu') {
    const { items } = await api('/api/owner/menu');
    box.innerHTML = `
    <div class="panel"><div class="panelhead"><h2>Add / edit item</h2></div><div id="err"></div>
      <input type="hidden" id="itemId">
      <label>Item name</label><input id="name">
      <div class="row"><div style="flex:1"><label>Price (₹, pura number jaise 199)</label><input id="price" type="number" min="1" max="100000" step="1" inputmode="numeric"></div>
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
        const scale = Math.min(1, 640 / Math.max(img.width, img.height));
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        // Compressed WebP; fall back to JPEG where canvas WebP is unsupported.
        photoData = c.toDataURL('image/webp', 0.72);
        if (!photoData.startsWith('data:image/webp')) photoData = c.toDataURL('image/jpeg', 0.78);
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
  let lastOrders = [];
  function render(orders) {
    lastOrders = orders;
    try {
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
      app.querySelectorAll('[data-kfilter]').forEach((b) => b.onclick = () => { kFilter = b.dataset.kfilter; render(lastOrders); });
      const shown = orders.filter((o) => kFilter === 'All' || o.status === kFilter || (kFilter === 'Preparing' && o.status === 'Confirmed'));
      document.getElementById('orders').innerHTML = shown.length ? '<div class="orders-grid">' + shown.map((o) => {
        const next = nextBtn[o.status];
        return orderCard(o, `<div class="actions">
          ${next ? `<button class="btn ${next[0] === 'Served' ? 'green' : 'dark'} small" data-status="${next[0]}" data-id="${o.id}">${next[1]}</button>` : ''}
          ${o.status === 'Placed' ? `<button class="btn danger small" data-reject="${o.id}">Reject</button>` : ''}
        </div>`);
      }).join('') + '</div>' : '<div class="empty">No active orders here. New orders will appear automatically.</div>';
      app.querySelectorAll('[data-status]').forEach((b) => b.onclick = () => withBusy(b, async () => {
        try { const out = await api('/api/kitchen/order-status', { orderId: Number(b.dataset.id), status: b.dataset.status }); toast('Order updated'); if (out.orders) render(out.orders); }
        catch (e) { toast(e.message); }
      }));
      app.querySelectorAll('[data-reject]').forEach((b) => b.onclick = async () => {
        const reason = prompt('Reason for rejecting (customer will see this):', 'Item finished');
        if (reason === null) return;
        await withBusy(b, async () => { try { const out = await api('/api/kitchen/order-status', { orderId: Number(b.dataset.reject), status: 'Rejected', reason }); if (out.orders) render(out.orders); } catch (e) { toast(e.message); } });
      });
    } catch (e) {
      document.getElementById('offline').classList.remove('hidden');
    }
  }
  // Realtime push (SSE) — no polling. Initial snapshot arrives as first event.
  if (window.EventSource) {
    const es = new EventSource('/api/kitchen/events');
    es.addEventListener('orders', (ev) => { try { render(JSON.parse(ev.data).orders); } catch {} });
    es.onerror = () => { /* EventSource reconnects automatically */ };
    onCleanup(() => es.close());
  } else {
    const { orders } = await api('/api/kitchen/orders'); render(orders);
  }
}

/* ---------------- SUPER ADMIN ---------------- */
async function superPage() {
  const st = await api('/api/superadmin/status');
  if (st.setupNeeded) {
    if (!st.bootstrapConfigured) {
      app.innerHTML = authShell('Super Admin setup disabled', 'System owner only', `
        <div class="error">Setup abhi band hai. Pehle Vercel me <strong>SUPERADMIN_BOOTSTRAP_SECRET</strong> env var set karo (kam se kam 32 characters ka lamba random secret), redeploy karo, phir yahan setup karo. Detail: docs/SECURITY-OPERATIONS.md</div>`);
      return;
    }
    app.innerHTML = authShell('Create your Super Admin account', 'One-time setup — system owner only', `
      <p class="muted" style="margin-bottom:12px">This can be done only once. Bootstrap secret wahi dalo jo server (Vercel env) me set kiya tha. Setup ke baad woh secret env se hata dena.</p><div id="err"></div>
      <label>Bootstrap secret</label><input id="bootstrapSecret" type="password" autocomplete="off">
      <label>Username</label><input id="username">
      <label>Password (10+ characters, bada+chhota letter aur number)</label><input id="password" type="password">
      <button class="btn" id="go" style="width:100%;padding:14px">Create account</button>`);
    document.getElementById('go').onclick = async () => {
      try { await api('/api/superadmin/setup', { bootstrapSecret: v('bootstrapSecret'), username: v('username'), password: v('password') }); route(); }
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

