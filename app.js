/* HotelOps — Supabase-backed app */
const APP_VERSION = 27;
const SUPABASE_URL = 'https://vjaibkfckxauoxdsojfn.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_yqOFCrP8mBYm32x2cUYFYg_eHMDWB18';
const client = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

let userEmail = '';
let properties = [], rooms = [], orders = [], historyRows = [], downHistory = [];
let adminProfiles = null, adminLoading = false, adminError = '';
let currentTab = 'overview';
let f = { property: 'all', roomStatus: 'all', roomSearch: '', orderStatus: 'open', orderProperty: 'all', histProperty: 'all', histSearch: '' };
/* Per-user scoping: profile.property_id NULL (or role 'admin') = all-properties admin.
   Managers/staff are assigned one or more hotels (profiles.property_ids, with
   property_id kept as the primary). One hotel -> locked to it; several -> they
   can switch between their own hotels. RLS enforces the set server-side, and
   the loaded `properties` array is already limited to what they may see. */
let profile = null;
const isAdmin = () => !!profile && (profile.role === 'admin' || !profile.property_id);
const myPropIds = () => {
  if (!profile) return [];
  if (Array.isArray(profile.property_ids) && profile.property_ids.length) return profile.property_ids;
  return profile.property_id ? [profile.property_id] : [];
};
const scopedProp = () => { const ids = myPropIds(); return (!isAdmin() && ids.length === 1) ? ids[0] : null; };
const multiProp = () => !isAdmin() && myPropIds().length > 1;
const canPickProp = () => isAdmin() || multiProp();
const allPropsLabel = () => isAdmin() ? 'All properties' : 'All my hotels';

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const todayISO = () => { const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); };
const isOverdue = o => o.expected_return_date && o.expected_return_date < todayISO() && o.status !== 'completed';
const propName = id => { const p = properties.find(p => p.id === id); return p ? p.name : '—'; };
const roomLabel = o => { const r = rooms.find(r => r.id === o.room_id); return r ? 'Room ' + r.room_number : ''; };
const fmtDateTime = ts => { try { return new Date(ts).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}); } catch(e){ return ''; } };
const fmtDate = ts => { try { return new Date(ts).toLocaleDateString([], {month:'short',day:'numeric'}); } catch(e){ return ''; } };
const fmtLastActive = ts => {
  if (!ts) return 'Never';
  try {
    const d = new Date(ts), now = new Date();
    const time = d.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
    const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff <= 0) return 'today ' + time;
    if (diff === 1) return 'yesterday ' + time;
    return fmtDateTime(ts);
  } catch(e){ return 'Never'; }
};
const fmtDue = d => { const p = String(d||'').split('-').map(Number); if (p.length!==3 || p.some(isNaN)) return String(d||''); const dt=new Date(p[0],p[1]-1,p[2]); return isNaN(dt) ? String(d||'') : dt.toLocaleDateString([], {month:'short',day:'numeric'}); };
const fmtMoney = n => '$' + (Number(n) || 0).toLocaleString([], { maximumFractionDigits: 2 });

/* ---------- DOWN-ROOM AGING + REPEAT OFFENDERS (2026-12-26) ---------- */
const downSinceTs = r => {
  if (!r || r.status === 'available') return null;
  if (r.down_since) return r.down_since;
  const oo = orders.find(o => o.room_id === r.id && o.status !== 'completed');
  if (oo && oo.created_at) return oo.created_at;
  /* No down_since / open order: use the most recent recorded room-down
     event for this room from loaded history (a real recorded date,
     never a fabricated one). */
  const ev = downHistory
    .filter(h => h.property_id === r.property_id && String(h.room_number) === String(r.room_number) &&
      (h.event_type === 'room_down' || (h.event_type === 'status_change' && /to maintenance/i.test(h.details || ''))))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
  return ev ? ev.created_at : null;
};
const downAgeDays = r => {
  if (!r || r.status === 'available') return null;
  const ts = downSinceTs(r);
  if (!ts) return null;
  const then = new Date(ts); if (isNaN(then)) return null;
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return Math.max(0, Math.round((day(new Date()) - day(then)) / 86400000));
};
const agingBadge = r => {
  if (!r || r.status === 'available') return '';
  const d = downAgeDays(r);
  if (d == null) return ' <span class="badge age-unknown">Down — date unknown</span>';
  if (d >= 7) return ` <span class="badge age-red">Down ${d}d</span>`;
  if (d >= 3) return ` <span class="badge age-amber">Down ${d}d</span>`;
  return '';
};
const downCount90 = r => downHistory.filter(h =>
  h.property_id === r.property_id && String(h.room_number) === String(r.room_number) &&
  (h.event_type === 'room_down' || (h.event_type === 'status_change' && /to maintenance/i.test(h.details || '')))).length;
const ordinal = n => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th');
const repeatBadge = r => { const n = downCount90(r); return n >= 3 ? ` <span class="badge repeat">⚠ ${ordinal(n)} time down in 90d</span>` : ''; };
function agingSection() {
  const down = rooms.filter(r => r.status !== 'available');
  const aged = down.filter(r => (downAgeDays(r) ?? -1) >= 3)
    .sort((a, b) => downAgeDays(b) - downAgeDays(a));
  const unknown = down.filter(r => downAgeDays(r) == null);
  const repeats = rooms.filter(r => downCount90(r) >= 3)
    .sort((a, b) => downCount90(b) - downCount90(a));
  if (!aged.length && !unknown.length && !repeats.length) return '';
  const row = (r, extra) => `<div class="spend-row alert-row" data-alert-room="${r.id}" data-alert-prop="${r.property_id}"><span>Room ${esc(r.room_number)} · ${esc(propName(r.property_id))}${r.notes ? `<br><small style="color:#64748b">${esc(r.notes)}</small>` : ''}</span><span style="text-align:right">${extra}</span></div>`;
  let html = '';
  if (aged.length || unknown.length) {
    html += `<div class="card alert-card"><div class="prop-name">⏰ Down a while</div><div class="spend-rows">` +
      aged.map(r => row(r, agingBadge(r))).join('') +
      unknown.map(r => row(r, agingBadge(r))).join('') + `</div></div>`;
  }
  if (repeats.length) {
    html += `<div class="card alert-card"><div class="prop-name">⚠ Repeat offenders (90 days)</div><div class="spend-rows">` +
      repeats.map(r => row(r, repeatBadge(r))).join('') + `</div></div>`;
  }
  return html;
}

/* ---------- PHOTOS (Supabase Storage, bucket 'work-order-photos') ---------- */
/* Bucket is private; photos are shown via short-lived signed URLs.
   Everything here fails soft: until the storage migration is applied the
   bucket won't exist, uploads/signing just return null and the flow
   continues without a photo. */
const photoUrlCache = {};
async function signedPhotoUrl(path) {
  if (!path) return null;
  if (photoUrlCache[path]) return photoUrlCache[path];
  try {
    const { data, error } = await client.storage.from('work-order-photos').createSignedUrl(path, 3600);
    if (error || !data || !data.signedUrl) return null;
    photoUrlCache[path] = data.signedUrl;
    return data.signedUrl;
  } catch (e) { return null; }
}
function photoProblem(file) {
  if (!file) return null;
  if (file.size > 15*1024*1024) return 'photo is over 15 MB';
  if (file.type && !file.type.startsWith('image/')) return 'that file is not an image';
  if (/heic|heif/i.test(file.type||'') || /\.(heic|heif)$/i.test(file.name||'')) return 'HEIC photos do not display in the app — use JPG/PNG';
  return null;
}
async function uploadReportPhoto(file, pid) {
  try {
    const ext = ((file.name || '').split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const path = pid + '/tmp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    const { error } = await client.storage.from('work-order-photos')
      .upload(path, file, { contentType: file.type || 'image/jpeg' });
    if (error) throw error;
    return path;
  } catch (e) { return null; }
}
function openPhotoModal(url) {
  openModal(`
    <div class="photo-modal"><img src="${esc(url)}" alt="Work order photo"></div>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Close</button>
    </div>`);
}

/* ---------- REPAIR SPEND (this month, from completed orders' cost) ---------- */
function repairSpendSection() {
  const now = new Date();
  const ym = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0');
  const monthLabel = now.toLocaleString([], { month: 'long' });
  const done = orders.filter(o => o.status === 'completed' && o.completed_at &&
    (d => d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0'))(new Date(o.completed_at)) === ym && (Number(o.cost) || 0) > 0);
  const total = done.reduce((s, o) => s + (Number(o.cost) || 0), 0);
  if (!total) return '';
  const props = properties; // RLS already limits this to the viewer's hotels
  const rows = props.map(p => {
    const sum = done.filter(o => o.property_id === p.id).reduce((s, o) => s + (Number(o.cost) || 0), 0);
    return sum ? `<div class="spend-row"><span>${esc(p.name)}</span><strong>${fmtMoney(sum)}</strong></div>` : '';
  }).join('');
  return `<div class="card spend-card"><div class="prop-name">🔧 Repair spend · ${monthLabel}</div>
    <div class="spend-rows">${rows}</div>
    <div class="spend-total"><span>Total</span><strong>${fmtMoney(total)}</strong></div></div>`;
}

/* ---------- AUTH ---------- */
const APP_URL = 'https://tulsaeconomyinn.github.io/hotelops/';
let inRecovery = false;

function showRecovery() {
  inRecovery = true;
  history.replaceState(null, '', APP_URL);
  $('login-view').classList.add('hidden');
  $('app-view').classList.add('hidden');
  $('recovery-view').classList.remove('hidden');
}

/* KPI taps via document delegation: survives every re-render, and a tap on
   any child (number/label) still resolves to the card. Registered once. */
let kpiDelegationBound = false;
function bindKpiDelegation() {
  if (kpiDelegationBound) return; kpiDelegationBound = true;
  document.addEventListener('click', e => {
    const c = e.target && e.target.closest ? e.target.closest('[data-kpi]') : null;
    if (!c) return;
    f.property = scopedProp() || 'all'; f.roomStatus = c.dataset.kpi; f.roomSearch = ''; switchTab('rooms');
  });
}
/* Same URL forever: index.html's loader fetches version.json fresh and
   loads the current app.js, so a plain reload of this same URL is the
   update. If a newer version exists, reload once (no ?v= in the URL). */
async function checkForUpdate() {
  try {
    const r = await fetch('version.json', { cache: 'no-store' });
    if (!r.ok) return false;
    const j = await r.json();
    const live = j && j.version ? parseInt(j.version, 10) : 0;
    if (live > APP_VERSION && sessionStorage.getItem('hotelops-updated-to') !== String(live)) {
      sessionStorage.setItem('hotelops-updated-to', String(live));
      location.reload();
      return true;
    }
  } catch (e) {}
  return false;
}

async function init() {
  bindKpiDelegation();
  if (await checkForUpdate()) return;
  if (!client) { $('login-view').classList.remove('hidden'); const e=$('login-error'); e.textContent='Could not load the app library — check your connection and refresh.'; e.classList.remove('hidden'); return; }
  client.auth.onAuthStateChange(event => { if (event === 'PASSWORD_RECOVERY') showRecovery(); else if (event === 'SIGNED_OUT' && !$('app-view').classList.contains('hidden')) location.reload(); });
  const hasRecoveryCode = new URLSearchParams(location.search).get('code') || location.hash.includes('type=recovery');
  const { data } = await client.auth.getSession();
  if (hasRecoveryCode) { /* wait for PASSWORD_RECOVERY event */ }
  else if (data.session) { await enterApp(data.session.user.email, data.session.user.id); }
  else { $('login-view').classList.remove('hidden'); }

  $('login-btn').onclick = doLogin;
  $('forgot-btn').onclick = doForgotPassword;
  $('recovery-btn').onclick = doRecoverySave;
  $('login-password').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  $('signout-btn').onclick = async () => { await client.auth.signOut(); location.reload(); };
  $('refresh-btn').onclick = async () => { if (!(await checkForUpdate())) loadAll(); };
  $('user-chip').onclick = e => { if (e.target.closest('#user-menu')) return; e.stopPropagation(); $('user-menu').classList.toggle('hidden'); };
  document.addEventListener('click', e => { if (!e.target.closest('#user-chip')) $('user-menu').classList.add('hidden'); });
  $('change-pw-btn').onclick = changePassword;
  document.querySelectorAll('.tab').forEach(t => t.onclick = () => switchTab(t.dataset.tab));
  $('modal-overlay').onclick = e => { if (e.target.id === 'modal-overlay') closeModal(); };
}

async function doLogin() {
  const email = $('login-email').value.trim(), password = $('login-password').value;
  const errBox = $('login-error');
  errBox.classList.add('hidden');
  if ($('login-btn').disabled) return; $('login-btn').disabled = true;
  $('login-btn').textContent = 'Signing in…';
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  $('login-btn').textContent = 'Sign in'; $('login-btn').disabled = false;
  if (error) { errBox.textContent = error.message; errBox.classList.remove('hidden'); return; }
  await enterApp(data.user.email, data.user.id);
}

async function doForgotPassword() {
  const email = $('login-email').value.trim();
  const errBox = $('login-error'), infoBox = $('login-info');
  errBox.classList.add('hidden'); infoBox.classList.add('hidden');
  if (!email) { errBox.textContent = 'Type your email above first.'; errBox.classList.remove('hidden'); return; }
  if ($('forgot-btn').disabled) return; $('forgot-btn').disabled = true;
  $('forgot-btn').textContent = 'Sending…';
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: APP_URL });
  $('forgot-btn').textContent = 'Forgot password?'; $('forgot-btn').disabled = false;
  if (error) { errBox.textContent = error.message; errBox.classList.remove('hidden'); return; }
  infoBox.textContent = 'Reset link sent — check your email (including spam).';
  infoBox.classList.remove('hidden');
}

async function doRecoverySave() {
  const pw = $('recovery-password').value, confirm = $('recovery-confirm').value;
  const errBox = $('recovery-error');
  errBox.classList.add('hidden');
  if (pw.length < 6) { errBox.textContent = 'Password must be at least 6 characters.'; errBox.classList.remove('hidden'); return; }
  if (pw !== confirm) { errBox.textContent = 'Passwords do not match.'; errBox.classList.remove('hidden'); return; }
  if ($('recovery-btn').disabled) return; $('recovery-btn').disabled = true;
  $('recovery-btn').textContent = 'Saving…';
  const { error } = await client.auth.updateUser({ password: pw });
  $('recovery-btn').textContent = 'Save new password'; $('recovery-btn').disabled = false;
  if (error) { errBox.textContent = error.message; errBox.classList.remove('hidden'); return; }
  await client.auth.signOut();
  location.reload();
}

async function enterApp(email, userId) {
  userEmail = email;
  // Fetch the user's profile: role + property decides what they can see.
  const { data: prof } = await client.from('profiles')
    .select('role, property_id, property_ids').eq('id', userId).single();
  if (!prof) {
    // No profile row -> RLS would show nothing. Fail closed with a clear message.
    await client.auth.signOut();
    $('app-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    const errBox = $('login-error');
    errBox.textContent = 'No HotelOps profile for this account — ask your admin to set you up.';
    errBox.classList.remove('hidden');
    return;
  }
  profile = prof;
  // Last-active stamp for the admin screen. Fire-and-forget: never block or
  // break login if the RPC/column isn't there yet.
  try { client.rpc('touch_last_seen').then(() => {}, () => {}); } catch(e) {}
  const at = $('tab-admin'); if (at) at.style.display = isAdmin() ? '' : 'none';
  if (!isAdmin() && scopedProp()) {
    // Single-hotel login: lock every property filter to their hotel.
    // Multi-hotel logins keep 'all', which means all of THEIR hotels.
    f.property = f.orderProperty = f.histProperty = scopedProp();
  }
  $('login-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');
  $('user-email').textContent = email;
  await loadAll();
}

function changePassword() {
  $('user-menu').classList.add('hidden');
  openModal(`
    <h3>Change password</h3>
    <label>New password<input type="password" id="npw" placeholder="••••••••"></label>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="npw-save">Save</button>
    </div>`);
  $('npw-save').onclick = async () => {
    if ($('npw-save').disabled) return; $('npw-save').disabled = true;
    const pw = $('npw').value;
    if (pw.length < 6) { $('npw-save').disabled = false; alert('Password must be at least 6 characters.'); return; }
    const { error } = await client.auth.updateUser({ password: pw });
    $('npw-save').disabled = false;
    if (error) alert(error.message); else { alert('Password updated.'); closeModal(); }
  };
}

/* ---------- DATA ---------- */
async function loadAll() {
  const content = $('tab-content');
  content.innerHTML = '<div class="loading">Loading…</div>';
  const since90 = new Date(Date.now() - 90 * 86400000).toISOString();
  let p, r, o, h, dh;
  try {
  [p, r, o, h, dh] = await Promise.all([
    client.from('properties').select('*').order('name'),
    client.from('rooms').select('*').order('room_number'),
    client.from('work_orders').select('*').order('created_at', { ascending: false }),
    client.from('room_history').select('*').order('created_at', { ascending: false }).limit(300),
    client.from('room_history').select('property_id, room_number, event_type, details, created_at')
      .in('event_type', ['room_down', 'status_change']).gte('created_at', since90)
      .order('created_at', { ascending: false }).limit(2000)
  ]);
  } catch (e) {
    content.innerHTML = '<div class="empty">Could not load data. Check connection and tap \u21bb to retry.</div>';
    return;
  }
  if (p.error || r.error || o.error || h.error) {
    content.innerHTML = '<div class="empty">Could not load data. Tap ↻ to retry.<br><small>' + esc((p.error||r.error||o.error||h.error).message) + '</small></div>';
    return;
  }
  properties = p.data; rooms = r.data; orders = o.data; historyRows = h.data; downHistory = (dh && !dh.error && dh.data) || [];
  adminProfiles = null;
  if (currentTab === 'admin' && isAdmin()) loadAdminProfiles();
  const ht = $('header-title');
  if (ht) {
    if (isAdmin()) ht.innerHTML = '🏨 HotelOps<span class="app-version">v' + APP_VERSION + '</span>';
    else if (scopedProp()) {
      const sp = properties.find(p => p.id === scopedProp());
      ht.innerHTML = '🏨 HotelOps<span class="app-version">v' + APP_VERSION + '</span> <span class="header-prop">· ' + esc(sp ? sp.name : '') + '</span>';
    } else {
      ht.innerHTML = '🏨 HotelOps<span class="app-version">v' + APP_VERSION + '</span> <span class="header-prop">· My hotels</span>';
    }
  }
  render();
}

async function logHistory({ property_id, room_id, room_number, event_type, details }) {
  const { error } = await client.from('room_history').insert({
    property_id, room_id: room_id || null, room_number: room_number || null,
    event_type, details, created_by: userEmail
  });
  if (error) console.warn('History not saved:', error.message);
}

/* ---------- NAV ---------- */
function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  if (tab === 'admin' && isAdmin() && !adminProfiles && !adminLoading) loadAdminProfiles();
  render();
}

function render() {
  const c = $('tab-content');
  if (currentTab === 'overview') c.innerHTML = viewOverview();
  else if (currentTab === 'rooms') c.innerHTML = viewRooms();
  else if (currentTab === 'orders') c.innerHTML = viewRooms();
  else if (currentTab === 'team') c.innerHTML = viewTeam();
  else if (currentTab === 'admin') c.innerHTML = viewAdmin();
  else if (currentTab === 'history') c.innerHTML = viewHistory();
  bindView();
}

/* ---------- OVERVIEW ---------- */
function viewOverview() {
  if (!properties.length) return '<div class="empty">No properties yet.</div>';
  const total = rooms.length;
  const avail = rooms.filter(r => r.status === 'available').length;
  const out = total - avail;
  const openOrders = orders.filter(o => o.status !== 'completed').length;
  const od = orders.filter(o => isOverdue(o)).length;
  const kpis = `
    <div class="kpi-grid">
      <button type="button" class="kpi-card kpi-link" data-kpi="all" aria-label="View all rooms"><span class="kpi-chev" aria-hidden="true">›</span><span class="kpi-label">Total rooms</span><span class="kpi-num">${total}</span><span class="kpi-cap">${properties.length > 1 ? 'Across ' + properties.length + ' properties' : esc(propName(scopedProp()))}</span></button>
      <button type="button" class="kpi-card kpi-link" data-kpi="available" aria-label="View available rooms"><span class="kpi-chev" aria-hidden="true">›</span><span class="kpi-label">Available</span><span class="kpi-num good">${avail}</span><span class="kpi-cap">${total ? Math.floor(avail / total * 100) : 0}% ready to sell</span></button>
      <button type="button" class="kpi-card kpi-link" data-kpi="maintenance" aria-label="View out of service rooms"><span class="kpi-chev" aria-hidden="true">›</span><span class="kpi-label">Out of service</span><span class="kpi-num ${out ? 'warn' : ''}">${out}</span><span class="kpi-cap">Needs work</span></button>
    </div>`;
  const headName = isAdmin() ? 'Portfolio' : (scopedProp() ? esc(propName(scopedProp())) : 'My hotels');
  return `<div class="section-head"><h2>${headName}</h2></div>
    <button class="btn-primary report-down-btn" id="report-down-btn">🚨 Report room down</button>` + kpis + agingSection() + repairSpendSection() + properties.map(p => {
    const pr = rooms.filter(r => r.property_id === p.id);
    const pavail = pr.filter(r => r.status === 'available').length;
    const pout = pr.filter(r => r.status !== 'available').length;
    const popen = orders.filter(o => o.property_id === p.id && o.status !== 'completed').length;
    const pod = orders.filter(o => o.property_id === p.id && isOverdue(o)).length;
    const pct = pr.length ? Math.round(pavail / pr.length * 100) : 0;
    return `<div class="card prop-card" data-prop="${p.id}">
      <div class="prop-name">${esc(p.name)}</div>
      <div class="prop-addr">${esc(p.address || '')}</div>
      <div class="pbar"><div class="pbar-fill" style="width:${pct}%"></div></div>
      <div class="prop-sub">${pavail} / ${pr.length} available${pout ? ' · ' + pout + ' down' : ''}</div>
      <div class="stat-row">
        <div class="stat ok"><div class="n">${pavail}</div><div class="l">Available</div></div>
        <div class="stat ${pout ? 'warn' : ''}"><div class="n">${pout}</div><div class="l">Out of svc</div></div>
      </div>
    </div>`;
  }).join('');
}

/* ---------- ROOMS ---------- */
function viewRooms() {
  const propSel = canPickProp()
    ? `<select id="f-property" aria-label="Property">${['<option value="all">' + allPropsLabel() + '</option>'].concat(properties.map(p => `<option value="${p.id}" ${f.property === p.id ? 'selected' : ''}>${esc(p.name)}</option>`)).join('')}</select>`
    : '';
  const chips = ['all', 'available', 'maintenance'].map(s =>
    `<button class="chip ${f.roomStatus === s ? 'active' : ''}" data-rs="${s}">${s === 'all' ? 'All' : s[0].toUpperCase() + s.slice(1)}</button>`).join('');
  let list = rooms.filter(r =>
    (f.property === 'all' || r.property_id === f.property) &&
    (f.roomStatus === 'all' || (f.roomStatus === 'maintenance' ? r.status !== 'available' : r.status === f.roomStatus)) &&
    (!f.roomSearch || String(r.room_number).toLowerCase().includes(f.roomSearch.toLowerCase())));
  // sort: non-available first, then room number
  list.sort((a, b) => (a.status === 'available') - (b.status === 'available') || a.room_number.localeCompare(b.room_number, undefined, { numeric: true }));
  const rows = list.map(r => {
    // Table layout: aligned columns. Under the hotel name, only the date
    // the down entry was created; reason / due / assignee get own columns.
    const down = r.status !== 'available';
    const oo = down ? orders.find(o => o.room_id === r.id && o.status !== 'completed') : null;
    const enteredAt = down ? downSinceTs(r) : null;
    const inLine = enteredAt ? `<div class="room-in">Entered: ${fmtDateTime(enteredAt)}</div>` : '';
    const dueCell = !oo ? '—' : (oo.expected_return_date ? `<span class="${isOverdue(oo) ? 'due-od' : ''}">${fmtDue(oo.expected_return_date)}${isOverdue(oo) ? ' ⚠️' : ''}</span>` : '—');
    return `
    <tr class="room-trow" data-room="${r.id}">
      <td><div class="room-num">Room ${esc(r.room_number)}</div><div class="room-prop">${esc(propName(r.property_id))}</div>${inLine}</td>
      <td><span class="badge ${down ? 'maintenance' : 'available'}">${down ? 'maintenance' : 'available'}</span>${down ? agingBadge(r) + repeatBadge(r) : ''}</td>
      <td class="rt-reason">${oo && oo.title ? esc(oo.title) : (r.notes ? esc(r.notes) : '—')}${enteredAt ? `<div class="room-in">${fmtDateTime(enteredAt)}</div>` : ''}${oo && oo.photo_path ? `<img class="order-thumb room-thumb" data-photo="${esc(oo.photo_path)}" style="display:none" alt="Room photo">` : ''}</td>
      <td>${dueCell}</td>
      <td>${oo ? esc(oo.assigned_to || 'Unassigned') : '—'}</td>
    </tr>`;
  }).join('');
  const table = list.length ? `<div class="table-wrap"><table class="rooms-table"><thead><tr><th>Room</th><th>Status</th><th>Reason for Down</th><th>Due Date</th><th>Assigned To</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="empty">No rooms match. Add rooms to get started.</div>';
  return `
    <div class="section-head"><h2>Rooms Status</h2><div style="display:flex;gap:8px"><button class="btn-secondary btn-small" id="new-order-btn">+ New order</button><button class="btn-secondary btn-small" id="fix-rooms-btn">Fix room list</button><button class="btn-secondary btn-small" id="add-room-btn">+ Add room</button></div></div>
    <div class="filter-bar">${propSel}
    <input type="search" id="f-search" aria-label="Search room number" placeholder="Search room #" value="${esc(f.roomSearch)}"></div>
    <div class="chips">${chips}</div>
    ${table}
    <button class="fab" id="fab-room">+</button>`;
}

function openRoomModal(roomId) {
  const r = rooms.find(x => x.id === roomId);
  if (!r) return;
  const curStatus = r.status === 'available' ? 'available' : 'maintenance';
  const stBtns = ['available', 'maintenance'].map(s =>
    `<button class="chip ${curStatus === s ? 'active' : ''}" data-setst="${s}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('');
  // Managers may delete rooms in their own property when the room has no
  // work orders or history (enforced by RLS too). Hide the button when the
  // client can see the room has history; admins keep unconditional delete.
  const hasHistory = orders.some(o => o.room_id === r.id) || historyRows.some(h => h.room_id === r.id);
  // Open work orders for this room, with Start / Complete right here (the
  // Orders tab was removed at Sajan's request — its actions live here now).
  const roomOrders = orders.filter(o => o.room_id === r.id && o.status !== 'completed')
    .sort((a, b) => (isOverdue(b) - isOverdue(a)) || (b.created_at < a.created_at ? -1 : 1));
  const orderSection = roomOrders.length ? `
    <label>Open work order${roomOrders.length > 1 ? 's' : ''}</label>
    ${roomOrders.map(o => `
    <div class="modal-order">
      <div class="order-title" style="font-size:14px">${esc(o.title)} ${isOverdue(o) ? '<span class="badge overdue">OVERDUE</span>' : ''}</div>
      <div class="order-meta">👤 ${esc(o.assigned_to || 'Unassigned')}${o.expected_return_date ? ' · 📅 Due: ' + esc(fmtDue(o.expected_return_date)) : ''} · <span class="badge ${esc(o.status)}">${o.status.replace('_', ' ')}</span></div>
      ${o.description ? `<div style="font-size:13px;color:#475569">${esc(o.description)}</div>` : ''}
      ${o.photo_path ? `<img class="order-thumb" data-photo="${esc(o.photo_path)}" style="display:none" alt="Work order photo">` : ''}
      <div class="order-actions">
        ${o.status === 'open' ? `<button class="btn-secondary btn-small" data-mstart="${o.id}">Start →</button>` : ''}
        ${o.status === 'in_progress' ? `<button class="btn-primary btn-small" data-mcomplete="${o.id}">Complete ✓</button>` : ''}
      </div>
    </div>`).join('')}` : '';
  openModal(`
    <h3>Room ${esc(r.room_number)} <small style="color:#64748b">· ${esc(propName(r.property_id))}</small></h3>
    ${r.status !== 'available' ? `<p style="font-size:13px;color:#64748b;margin:0 0 8px">${downSinceTs(r) ? 'Entered: ' + fmtDateTime(downSinceTs(r)) : ''}${agingBadge(r)}${repeatBadge(r)}</p>` : (repeatBadge(r) ? `<p style="margin:0 0 8px">${repeatBadge(r)}</p>` : '')}
    <label>Room number<input id="room-num" maxlength="20" value="${esc(r.room_number)}" autocomplete="off"></label>
    <label>Status</label>
    <div class="status-btns">${stBtns}</div>
    <label>Notes<textarea id="room-notes" maxlength="1000" placeholder="e.g. waiting on parts…">${esc(r.notes || '')}</textarea></label>
    <label>Photo (optional, when marking down)<input type="file" id="room-photo" accept="image/*" capture="environment"></label>
    ${orderSection}
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="room-save">Save</button>
    </div>
    ${(isAdmin() || !hasHistory) ? '<button class="btn-secondary btn-danger" id="room-del" style="width:100%;margin-top:10px">Delete room</button>' : ''}`);
  let newStatus = curStatus;
  document.querySelectorAll('[data-mstart]').forEach(b => b.onclick = async () => { if (b.disabled) return; b.disabled = true; const id = b.dataset.mstart; closeModal(); await moveOrder(id, 'in_progress'); });
  document.querySelectorAll('[data-mcomplete]').forEach(b => b.onclick = () => openCompleteOrder(b.dataset.mcomplete));
  document.querySelectorAll('.modal-order img[data-photo]').forEach(async img => {
    const url = await signedPhotoUrl(img.dataset.photo);
    if (!url) return;
    img.src = url; img.style.display = '';
    img.onclick = e => { e.stopPropagation(); openPhotoModal(url); };
  });
  document.querySelectorAll('[data-setst]').forEach(b => b.onclick = () => {
    newStatus = b.dataset.setst;
    document.querySelectorAll('[data-setst]').forEach(x => x.classList.toggle('active', x === b));
  });
  $('room-save').onclick = async () => {
    if ($('room-save').disabled) return;
    const notes = $('room-notes').value.trim();
    const newNum = $('room-num').value.trim();
    if (!newNum) { alert('Room number cannot be empty.'); return; }
    if (rooms.some(x => x.id !== r.id && x.property_id === r.property_id && String(x.room_number).trim().toLowerCase() === newNum.toLowerCase())) {
      alert('Room ' + newNum + ' already exists at this hotel.'); return;
    }
    $('room-save').disabled = true; $('room-save').textContent = 'Saving…';
    const downSince = newStatus === 'available' ? null
      : (r.status === 'available' || !r.down_since ? new Date().toISOString() : r.down_since);
    const { error } = await client.from('rooms').update({ status: newStatus, notes: notes || null, room_number: newNum, down_since: downSince }).eq('id', r.id);
    if (error) { $('room-save').disabled = false; $('room-save').textContent = 'Save'; alert(error.message); return; }
    // Optional photo when marking down: attach to a work order (existing
    // open one for this room, else create one). Never blocks the save.
    const photoFile = $('room-photo').files && $('room-photo').files[0];
    if (photoFile && photoProblem(photoFile)) alert('Room saved. Note: ' + photoProblem(photoFile) + ', so no photo was attached.');
    else if (photoFile && newStatus !== 'available') {
      const photoPath = await uploadReportPhoto(photoFile, r.property_id);
      if (!photoPath) alert('Room saved. Note: the photo could not be uploaded.');
      else {
        const open = orders.find(o => o.room_id === r.id && o.status !== 'completed');
        if (open) {
          const { error: pe } = await client.from('work_orders').update({ photo_path: photoPath }).eq('id', open.id);
          if (pe) alert('Room saved. Note: photo uploaded but could not be attached.');
        } else {
          const row = { property_id: r.property_id, room_id: r.id, title: notes || 'Room down',
            status: 'open', priority: 'medium', description: 'Reported down from room popup.',
            assigned_to: null, created_by: userEmail, photo_path: photoPath };
          let { error: pe } = await client.from('work_orders').insert(row);
          if (pe && /photo_path/i.test(pe.message)) { const { photo_path: _d, ...r2 } = row; ({ error: pe } = await client.from('work_orders').insert(r2)); }
          if (pe) alert('Room saved. Note: photo could not be attached (' + pe.message + ').');
        }
      }
    }
    if (newStatus !== r.status) {
      await logHistory({ property_id: r.property_id, room_id: r.id, room_number: newNum,
        event_type: 'status_change', details: `Status changed from ${r.status} to ${newStatus}${notes ? ': ' + notes : ''}` });
    }
    if (newStatus === r.status && notes !== (r.notes || '')) {
      await logHistory({ property_id: r.property_id, room_id: r.id, room_number: newNum,
        event_type: 'notes_updated', details: `Notes updated: ${notes || '(cleared)'}` });
    }
    if (newNum !== r.room_number) {
      await logHistory({ property_id: r.property_id, room_id: r.id, room_number: newNum,
        event_type: 'room_renamed', details: `Room renumbered from ${r.room_number} to ${newNum}` });
    }
    closeModal(); await loadAll();
  };
  const rdel = $('room-del');
  if (rdel) rdel.onclick = async () => {
    if (rdel.disabled) return;
    if (!confirm(`Delete Room ${r.room_number}? Open orders keep their history but lose the room link.`)) return;
    rdel.disabled = true;
    const { error } = await client.from('rooms').delete().eq('id', r.id);
    if (error) { rdel.disabled = false; alert(error.message); return; }
    await logHistory({ property_id: r.property_id, room_id: null, room_number: r.room_number,
      event_type: 'room_deleted', details: `Room ${r.room_number} deleted` });
    closeModal(); await loadAll();
  };
}

function openAddRoom() {
  const admin = canPickProp();
  const propField = admin
    ? `<label>Property<select id="nr-prop">${properties.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`
    : '';
  openModal(`
    <h3>Add room</h3>
    ${propField}
    <label>Room number<input id="nr-num" maxlength="20" placeholder="e.g. 205"></label>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="nr-save">Add</button>
    </div>`);
  $('nr-save').onclick = async () => {
    if ($('nr-save').disabled) return;
    const num = $('nr-num').value.trim();
    if (!num) { alert('Enter a room number.'); return; }
    const pid = admin ? $('nr-prop').value : scopedProp();
    if (rooms.some(x => x.property_id === pid && String(x.room_number).trim().toLowerCase() === num.toLowerCase())) {
      alert('Room ' + num + ' already exists at this hotel.'); return;
    }
    $('nr-save').disabled = true;
    const { data, error } = await client.from('rooms').insert({ property_id: pid, room_number: num, status: 'available' }).select('id').single();
    if (error) { $('nr-save').disabled = false; alert(error.message); return; }
    await logHistory({ property_id: pid, room_id: data.id, room_number: num,
      event_type: 'room_added', details: `Room ${num} added` });
    closeModal(); await loadAll();
  };
}

/* ---------- FIX ROOM LIST (bulk editor) ----------
   Manager edits their hotel's whole room list in one textarea.
   Save adds rooms that are new and deletes rooms that were removed;
   rooms with work history can't be deleted (RLS) and are reported back. */
function openFixRooms() {
  if (canPickProp() && (!f.property || f.property === 'all')) {
    // Admin with no property selected: ask which hotel first.
    openModal(`
      <h3>Fix room list</h3>
      <p style="font-size:13px;color:#64748b;margin:0 0 12px">Pick the hotel whose room list you want to fix.</p>
      <label>Hotel<select id="frl-prop">${properties.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
      <div class="modal-actions">
        <button class="btn-secondary" onclick="closeModal()">Cancel</button>
        <button class="btn-primary" id="frl-pick">Continue</button>
      </div>`);
    $('frl-pick').onclick = () => openFixRoomsModal($('frl-prop').value);
    return;
  }
  openFixRoomsModal(canPickProp() ? f.property : scopedProp());
}

function openFixRoomsModal(pid) {
  const p = properties.find(x => x.id === pid);
  const current = rooms
    .filter(r => r.property_id === pid)
    .map(r => r.room_number.trim())
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  openModal(`
    <h3>Fix room list <small style="color:#64748b">· ${esc(p ? p.name : '')}</small></h3>
    <p style="font-size:13px;color:#64748b;margin:0 0 8px">Edit this list to match the hotel's real room numbers — one per line. Save adds new ones and removes wrong ones (rooms with work history are kept and flagged).</p>
    <label>Room numbers<textarea id="frl-text" rows="10" style="font-family:monospace" placeholder="101&#10;102&#10;201" autocomplete="off">${esc(current.join('\n'))}</textarea></label>
    <div id="frl-error" class="error-box hidden" style="margin-top:10px"></div>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="frl-save">Save list</button>
    </div>`);
  $('frl-save').onclick = () => saveRoomList(pid);
}

async function saveRoomList(pid) {
  const errBox = $('frl-error');
  errBox.classList.add('hidden');
  // Parse: trim, drop empty lines, dedupe case-insensitively.
  const seen = new Set();
  const wanted = [];
  $('frl-text').value.split('\n').forEach(line => {
    const t = line.trim();
    if (!t) return;
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k); wanted.push(t);
  });
  if (!wanted.length) {
    errBox.textContent = 'The list is empty — nothing to save.';
    errBox.classList.remove('hidden'); return;
  }
  const btn = $('frl-save');
  btn.textContent = 'Saving…'; btn.disabled = true;
  const cur = rooms.filter(r => r.property_id === pid);
  const curKeys = new Map(cur.map(r => [r.room_number.trim().toLowerCase(), r]));
  const wantedKeys = new Set(wanted.map(w => w.toLowerCase()));
  const toAdd = wanted.filter(w => !curKeys.has(w.toLowerCase()));
  const toRemove = cur.filter(r => !wantedKeys.has(r.room_number.trim().toLowerCase()));
  let added = 0;
  const removedNums = [], keptNums = [];
  // Add the new rooms first.
  for (const num of toAdd) {
    const { data, error } = await client.from('rooms')
      .insert({ property_id: pid, room_number: num, status: 'available' })
      .select('id, room_number').single();
    if (error) { alert('Could not add room ' + num + ': ' + error.message); break; }
    added++;
    await logHistory({ property_id: pid, room_id: data.id, room_number: num,
      event_type: 'room_added', details: `Room ${num} added from Fix room list` });
  }
  // Remove rooms that were taken off the list. RLS blocks any room that has
  // work orders or room history (and, until the room-delete migration runs,
  // blocks managers entirely) — failures go to the "kept" list.
  for (const r of toRemove) {
    const { error } = await client.from('rooms').delete().eq('id', r.id);
    if (error) keptNums.push(r.room_number); else removedNums.push(r.room_number);
  }
  await loadAll();
  openModal(`
    <h3>Room list updated</h3>
    <div class="info-box" style="margin:0">
      Added ${added} room${added === 1 ? '' : 's'}. Removed ${removedNums.length} wrong room${removedNums.length === 1 ? '' : 's'}.
      ${keptNums.length ? `<br><br>Couldn't remove these (they have work history) — ask an admin or rename them: <strong>${esc(keptNums.join(', '))}</strong>` : ''}
    </div>
    <div class="modal-actions">
      <button class="btn-primary" onclick="closeModal()">Done</button>
    </div>`);
}

/* ---------- REPORT ROOM DOWN ---------- */
/* One simple form: date, room, why, expected return, who's fixing it.
   Creates a work order AND marks the room maintenance (down), plus a history entry. */
function openReportDown() {
  const admin = canPickProp();
  const propField = admin
    ? `<label>Property<select id="rd-prop">${properties.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`
    : `<div class="static-prop">${esc(propName(scopedProp()))}</div>`;
  openModal(`
    <h3>🚨 Report room down</h3>
    ${propField}
    <label>Date<input type="date" id="rd-date" value="${todayISO()}"></label>
    <label>Room<input id="rd-room" maxlength="20" list="rd-room-list" placeholder="e.g. 214" autocomplete="off"><datalist id="rd-room-list"></datalist>
    <small class="hint">Type any number — if it's not in the system you'll be asked before it's added.</small></label>
    <label>What's wrong<input id="rd-reason" maxlength="200" placeholder="e.g. AC not cooling"></label>
    <label>Expected back<input type="date" id="rd-return"></label>
    <label>Who's working on it<input id="rd-who" maxlength="100" placeholder="Name"></label>
    <label>Photo (optional)<input type="file" id="rd-photo" accept="image/*" capture="environment"></label>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="rd-save">Report it</button>
    </div>`);
  const fillRooms = () => {
    const pid = admin ? $('rd-prop').value : scopedProp();
    $('rd-room-list').innerHTML =
      rooms.filter(r => r.property_id === pid)
        .sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true }))
        .map(r => `<option value="${esc(r.room_number)}">Room ${esc(r.room_number)} (${r.status})</option>`).join('');
  };
  if (admin) $('rd-prop').onchange = fillRooms;
  fillRooms();
  $('rd-save').onclick = async () => {
    const reason = $('rd-reason').value.trim();
    const roomNum = $('rd-room').value.trim();
    if (!roomNum) { alert('Enter a room number.'); return; }
    if (!reason) { alert('Say what\'s wrong with the room.'); return; }
    const pid = admin ? $('rd-prop').value : scopedProp();
    const dateVal = $('rd-date').value, retVal = $('rd-return').value;
    if (dateVal && dateVal > todayISO()) { alert('Date cannot be in the future.'); return; }
    if (retVal && dateVal && retVal < dateVal) { alert('Expected back cannot be before the report date.'); return; }
    const btn = $('rd-save'); if (btn.disabled) return; btn.textContent = 'Reporting…'; btn.disabled = true;
    let photoNote = '';
    try {
      // Self-correcting room numbers: find the typed room, or ask before creating it.
      let rm = rooms.find(r => r.property_id === pid && String(r.room_number).trim().toLowerCase() === roomNum.toLowerCase());
      if (!rm) {
        if (!confirm(`Room ${roomNum} isn't in the system for this hotel. Add it as a new room?`)) {
          btn.textContent = 'Report it'; btn.disabled = false;
          return;
        }
        const { data, error } = await client.from('rooms')
          .insert({ property_id: pid, room_number: roomNum, status: 'available' })
          .select('id, room_number').single();
        if (error) { alert(error.message); return; }
        rm = data;
        await logHistory({ property_id: pid, room_id: data.id, room_number: roomNum,
          event_type: 'room_added', details: `Room ${roomNum} added from Report room down` });
      }
      const rid = rm.id;
      const existingOpen = orders.find(o => o.room_id === rid && o.status !== 'completed');
      if (existingOpen && !confirm('Room ' + roomNum + ' already has an open work order ("' + existingOpen.title + '"). Add another report anyway?')) {
        btn.textContent = 'Report it'; btn.disabled = false; return;
      }
      const when = $('rd-date').value || todayISO();
      const ret = $('rd-return').value || null;
      const who = $('rd-who').value.trim() || null;
      // Photo upload is optional and non-blocking: if the bucket isn't set up
      // (or the upload fails) the order is still created without it.
      let photoPath = null;
      const file = $('rd-photo').files && $('rd-photo').files[0];
      if (file && photoProblem(file)) photoNote = ' (' + photoProblem(file) + ' — order saved without it)';
      else if (file) { photoPath = await uploadReportPhoto(file, pid); if (!photoPath) photoNote = ' (photo could not be uploaded — order saved without it)'; }
      const orderRow = {
        property_id: pid, room_id: rid, title: reason, status: 'open', priority: 'medium',
        description: 'Reported down on ' + when + '.' + (ret ? ' Expected back ' + ret + '.' : ''),
        assigned_to: who, created_by: userEmail, expected_return_date: ret, photo_path: photoPath
      };
      let { error: oerr } = await client.from('work_orders').insert(orderRow);
      if (oerr && photoPath && /photo_path/i.test(oerr.message)) {
        // photo_path column not migrated yet — retry without it
        const { photo_path: _drop, ...row2 } = orderRow;
        ({ error: oerr } = await client.from('work_orders').insert(row2));
      }
      if (oerr) { alert(oerr.message); return; }
      const downTs = (rm.status && rm.status !== 'available' && rm.down_since) ? rm.down_since
        : (when === todayISO() ? new Date().toISOString() : new Date(when + 'T12:00:00').toISOString());
      const { error: rerr } = await client.from('rooms').update({ status: 'maintenance', notes: reason, down_since: downTs }).eq('id', rid);
      if (rerr) { alert(rerr.message); return; }
      await logHistory({ property_id: pid, room_id: rid, room_number: rm.room_number,
        event_type: 'room_down', details: `Room reported down on ${when}: ${reason}${who ? ' — ' + who + ' on it' : ''}${ret ? ' — expected back ' + ret : ''}${photoNote}` });
      closeModal(); await loadAll();
      if (photoNote) alert('Room reported. Note:' + photoNote.replace(/^ \(/,' ').replace(/\)$/,'') + '.');
    } finally {
      btn.textContent = 'Report it'; btn.disabled = false;
    }
  };
}

/* ---------- WORK ORDERS ---------- */
function openNewOrder() {
  const admin = canPickProp();
  const propField = admin
    ? `<label>Property<select id="no-prop">${properties.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`
    : `<div class="static-prop">${esc(propName(scopedProp()))}</div>`;
  openModal(`
    <h3>New work order</h3>
    ${propField}
    <label>Room<select id="no-room"></select></label>
    <label>Title<input id="no-title" maxlength="200" placeholder="e.g. AC not cooling"></label>
    <label>Details<textarea id="no-desc" maxlength="1000" placeholder="What's wrong, what needs doing…"></textarea></label>
    <label>Assign to<input id="no-who" maxlength="100" list="assignees" placeholder="Name"><datalist id="assignees">${[...new Set(orders.map(o => o.assigned_to).filter(Boolean))].map(a => `<option value="${esc(a)}">`).join('')}</datalist></label>
    <label>Priority<select id="no-pri"><option value="low">Low</option><option value="medium" selected>Medium</option><option value="high">High</option><option value="urgent">Urgent</option></select></label>
    <label>Expected return date<input type="date" id="no-date"></label>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="no-save">Create</button>
    </div>`);
  const fillRooms = () => {
    const pid = admin ? $('no-prop').value : scopedProp();
    $('no-room').innerHTML = '<option value="">— No specific room —</option>' +
      rooms.filter(r => r.property_id === pid)
        .sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true }))
        .map(r => `<option value="${r.id}">Room ${esc(r.room_number)} (${r.status})</option>`).join('');
  };
  if (admin) $('no-prop').onchange = fillRooms;
  fillRooms();
  $('no-save').onclick = async () => {
    if ($('no-save').disabled) return;
    const title = $('no-title').value.trim();
    if (!title) { alert('Enter a title.'); return; }
    $('no-save').disabled = true;
    const pid = admin ? $('no-prop').value : scopedProp(), rid = $('no-room').value || null;
    const { data, error } = await client.from('work_orders').insert({
      property_id: pid, room_id: rid, title,
      description: $('no-desc').value.trim() || null,
      assigned_to: $('no-who').value.trim() || null,
      priority: $('no-pri').value, status: 'open',
      expected_return_date: $('no-date').value || null,
      created_by: userEmail
    }).select('id').single();
    if (error) { $('no-save').disabled = false; alert(error.message); return; }
    const rm = rooms.find(r => r.id === rid);
    await logHistory({ property_id: pid, room_id: rid, room_number: rm ? rm.room_number : null,
      event_type: 'work_order_created', details: `Work order opened: ${title}` });
    closeModal(); await loadAll();
  };
}

async function moveOrder(id, to, cost) {
  const o = orders.find(x => x.id === id);
  if (!o) return;
  const patch = { status: to };
  if (to === 'completed') {
    patch.completed_at = new Date().toISOString();
    if (cost != null) patch.cost = cost;
  }
  let { error } = await client.from('work_orders').update(patch).eq('id', id);
  if (error && cost != null && /cost/i.test(error.message)) {
    // cost column not migrated yet — complete without it
    delete patch.cost;
    ({ error } = await client.from('work_orders').update(patch).eq('id', id));
  }
  if (error) { alert(error.message); return; }
  const rm = rooms.find(r => r.id === o.room_id);
  await logHistory({ property_id: o.property_id, room_id: o.room_id, room_number: rm ? rm.room_number : null,
    event_type: 'work_order_status', details: `Work order "${o.title}" moved to ${to.replace('_', ' ')}${cost != null ? ' · cost ' + fmtMoney(cost) : ''}` });
  await loadAll();
}

function openCompleteOrder(id) {
  const o = orders.find(x => x.id === id);
  if (!o) return;
  openModal(`
    <h3>Complete work order</h3>
    <div class="co-title">${esc(o.title)}${roomLabel(o) ? ' · ' + esc(roomLabel(o)) : ''}</div>
    <label>Repair cost (optional)<input type="number" id="co-cost" inputmode="decimal" min="0" step="0.01" placeholder="$ 0.00"></label>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="co-save">Complete ✓</button>
    </div>`);
  $('co-save').onclick = async () => {
    if ($('co-save').disabled) return;
    const v = $('co-cost').value.trim();
    const cost = v === '' ? null : Number(v);
    if (v !== '' && (!isFinite(cost) || cost < 0)) { alert('Enter a valid cost, or leave it blank.'); return; }
    $('co-save').disabled = true;
    closeModal();
    await moveOrder(id, 'completed', cost);
  };
}

/* ---------- TEAM ---------- */
function viewTeam() {
  const open = orders.filter(o => o.status !== 'completed');
  const groups = {};
  open.forEach(o => { const k = o.assigned_to || 'Unassigned'; (groups[k] = groups[k] || []).push(o); });
  const names = Object.keys(groups).sort((a, b) => groups[b].length - groups[a].length);
  const rows = names.map(n => {
    const od = groups[n].filter(isOverdue).length;
    return `<div class="team-row" data-team="${esc(n)}">
      <div><div class="team-name">${esc(n)}</div>
      <div style="font-size:12px;color:#64748b">${od ? od + ' overdue · ' : ''}${groups[n].filter(o => o.priority === 'urgent').length} urgent</div></div>
      <div class="team-count">${groups[n].length}</div>
    </div>`;
  }).join('');
  return `<div class="section-head"><h2>Team workload</h2></div>
    ${addManagerSection()}
    <div style="font-size:13px;color:#64748b;margin-bottom:10px">Open work orders per person. Tap a row to see their orders.</div>
    ${rows || '<div class="empty">No open work orders.</div>'}`;
}

/* ---------- MANAGER ONBOARDING (admin only) ----------
   Admin enters email + name + hotel. The create-manager edge function makes
   the login, links the hotel, and emails the credentials. */
function addManagerSection() {
  if (!isAdmin()) return '';
  return `<div class="card am-card">
    <h3 style="margin:0 0 6px;font-size:17px;font-weight:800">Add manager</h3>
    <p style="font-size:13px;color:#64748b;margin:0 0 12px">Creates their login, assigns their hotel(s), and emails them the sign-in details automatically.</p>
    <label>Email<input type="email" id="am-email" placeholder="manager@example.com" autocomplete="off"></label>
    <label>Full name<input id="am-name" maxlength="100" placeholder="e.g. Jordan Lee" autocomplete="off"></label>
    <label>Assigned hotel(s) — tick all that apply</label>
    <div class="am-props">${properties.map(p => `<label class="check-row"><input type="checkbox" class="am-prop-check" value="${p.id}"> ${esc(p.name)}</label>`).join('')}</div>
    <button class="btn-primary" id="am-create">Create account &amp; send login</button>
    <div id="am-error" class="error-box hidden" style="margin-top:12px;margin-bottom:0"></div>
    <div id="am-result" class="hidden" style="margin-top:12px"></div>
  </div>`;
}

async function createManagerAccount() {
  const email = $('am-email').value.trim();
  const name = $('am-name').value.trim();
  const propertyIds = [...document.querySelectorAll('.am-prop-check:checked')].map(c => c.value);
  const errBox = $('am-error'), resBox = $('am-result');
  errBox.classList.add('hidden'); resBox.classList.add('hidden'); resBox.innerHTML = '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { errBox.textContent = 'Enter a valid email address.'; errBox.classList.remove('hidden'); return; }
  if (!propertyIds.length) { errBox.textContent = 'Tick at least one hotel for them.'; errBox.classList.remove('hidden'); return; }
  const btn = $('am-create');
  btn.textContent = 'Creating…'; btn.disabled = true;
  try {
    const { data: { session } } = await client.auth.getSession();
    if (!session) { errBox.textContent = 'You are not signed in.'; errBox.classList.remove('hidden'); return; }
    const resp = await fetch(SUPABASE_URL + '/functions/v1/create-manager', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + session.access_token, 'apikey': SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name, property_ids: propertyIds })
    });
    const out = await resp.json();
    if (!out.ok) { errBox.textContent = out.error || 'Something went wrong.'; errBox.classList.remove('hidden'); return; }
    resBox.classList.remove('hidden');
    resBox.innerHTML = `<div class="info-box" style="margin-top:0">
      <strong>✅ Account created.</strong> Login details were emailed to ${esc(email)}.<br><br>
      Password:<br>
      <code id="am-temp" class="am-temp">${esc(out.tempPassword)}</code><br>
      <button class="btn-secondary btn-small" id="am-copy" style="margin-top:8px">📋 Copy password</button><br>
      
    </div>`;
    $('am-copy').onclick = async () => {
      const pw = $('am-temp').textContent;
      try { await navigator.clipboard.writeText(pw); $('am-copy').textContent = '✓ Copied'; }
      catch (e) {
        const ta = document.createElement('textarea'); ta.value = pw; document.body.appendChild(ta);
        ta.select(); try { document.execCommand('copy'); $('am-copy').textContent = '✓ Copied'; } catch (_) {}
        document.body.removeChild(ta);
      }
    };
    $('am-email').value = ''; $('am-name').value = ''; document.querySelectorAll('.am-prop-check').forEach(c => { c.checked = false; });
  } catch (e) {
    errBox.textContent = 'Could not reach the server. Check your connection and try again.';
    errBox.classList.remove('hidden');
  } finally {
    btn.textContent = 'Create account & send login'; btn.disabled = false;
  }
}

/* ---------- ADMIN (admin only) ----------
   Sajan's ask (2026-10-21): an admin section to (1) add new hotels,
   (2) add users across hotels easily, and (3) an access table — every
   person × every hotel, check/uncheck to grant or revoke access.
   No schema change needed: properties insert is admin-only by RLS and
   profiles update is admin-only by RLS, so this all runs client-side. */
const shortPropName = p => (String(p.name || '').split('(')[0] || p.name).trim();
const profileAccessIds = pr => {
  if (pr && Array.isArray(pr.property_ids) && pr.property_ids.length) return pr.property_ids.slice();
  return pr && pr.property_id ? [pr.property_id] : [];
};
/* Mirrors the DB's is_admin(): role 'admin' OR no primary property.
   Those accounts see every hotel no matter what, so their row is locked. */
const isFullAdminProfile = pr => !!pr && (pr.role === 'admin' || !pr.property_id);

async function loadAdminProfiles() {
  if (adminLoading) return;
  adminLoading = true; adminError = '';
  let { data, error } = await client.from('profiles')
    .select('id, email, name, role, property_id, property_ids, last_seen_at').order('email');
  if (error) {
    // last_seen_at column not migrated yet — fall back so Admin still loads.
    ({ data, error } = await client.from('profiles')
      .select('id, email, name, role, property_id, property_ids').order('email'));
  }
  adminLoading = false;
  if (error) { adminError = error.message; adminProfiles = []; }
  else adminProfiles = data || [];
  if (currentTab === 'admin') render();
}

function viewAdmin() {
  if (!isAdmin()) return '<div class="empty">Admins only.</div>';
  const hotelRows = properties.map(p => {
    const n = rooms.filter(r => r.property_id === p.id).length;
    return `<div class="spend-row"><span>${esc(p.name)}<br><small style="color:#64748b">${esc(p.address || '')}</small></span><span style="text-align:right"><strong>${n} rooms</strong><br><button class="btn-secondary btn-small" data-fixrooms="${p.id}" style="margin-top:4px">Room list</button></span></div>`;
  }).join('');
  let accessSection;
  if (adminError) {
    accessSection = `<div class="error-box">Could not load people: ${esc(adminError)}</div>`;
  } else if (!adminProfiles) {
    accessSection = '<div class="loading">Loading people…</div>';
  } else {
    const sorted = adminProfiles.slice().sort((a, b) =>
      (isFullAdminProfile(b) - isFullAdminProfile(a)) || String(a.email).localeCompare(String(b.email)));
    const head = properties.map(p => `<th class="acc-h" title="${esc(p.name)}">${esc(shortPropName(p))}</th>`).join('');
    const body = sorted.map(pr => {
      const ids = profileAccessIds(pr);
      const full = isFullAdminProfile(pr);
      const cells = properties.map(p => full
        ? '<td class="acc-cell"><span class="access-all">All ✓</span></td>'
        : `<td class="acc-cell"><input type="checkbox" data-acc-user="${pr.id}" data-acc-prop="${p.id}" ${ids.includes(p.id) ? 'checked' : ''} aria-label="${esc(pr.email)} — ${esc(p.name)}"></td>`).join('');
      return `<tr><td class="acc-person"><div class="team-name">${esc(pr.name || pr.email)}</div><div style="font-size:12px;color:#64748b">${esc(pr.email)} · ${esc(pr.role)}${full ? ' · all hotels' : ''}</div><div style="font-size:12px;color:#64748b">Last active: ${esc(fmtLastActive(pr.last_seen_at))}</div></td>${cells}</tr>`;
    }).join('');
    accessSection = `
      <div class="table-wrap"><table class="rooms-table access-table"><thead><tr><th class="acc-person">Person</th>${head}</tr></thead><tbody>${body}</tbody></table></div>
      <div id="access-saved" style="font-size:13px;color:#1E5B44;font-weight:600;margin-top:8px;min-height:18px"></div>
      <p style="font-size:13px;color:#64748b;margin:6px 0 0">Tick or untick to change which hotels a person can see — it saves instantly. Admins always see all hotels. Everyone else needs at least one hotel ticked.</p>`;
  }
  return `<div class="section-head"><h2>Admin</h2></div>
    <div class="card am-card">
      <h3 style="margin:0 0 6px;font-size:17px;font-weight:800">Add new hotel</h3>
      <p style="font-size:13px;color:#64748b;margin:0 0 12px">Creates the hotel right away. Add its room numbers next with “Room list” below (or Fix room list in Rooms Status).</p>
      <label>Hotel name<input id="nh-name" maxlength="120" placeholder="e.g. Economy Suites — New Location" autocomplete="off"></label>
      <label>Address<input id="nh-address" maxlength="200" placeholder="e.g. 123 Main St, Tulsa, OK" autocomplete="off"></label>
      <label>Total rooms (approx is fine)<input id="nh-rooms" type="number" inputmode="numeric" min="0" step="1" placeholder="e.g. 60"></label>
      <button class="btn-primary" id="nh-create">Add hotel</button>
      <div id="nh-error" class="error-box hidden" style="margin-top:12px;margin-bottom:0"></div>
    </div>
    ${addManagerSection()}
    <div class="card">
      <div class="prop-name">🔑 Hotel access</div>
      ${accessSection}
    </div>
    <div class="card">
      <div class="prop-name">🏨 Hotels (${properties.length})</div>
      <div class="spend-rows">${hotelRows}</div>
    </div>`;
}

async function createHotel() {
  const name = $('nh-name').value.trim();
  const address = $('nh-address').value.trim();
  const total = parseInt($('nh-rooms').value, 10);
  const errBox = $('nh-error');
  errBox.classList.add('hidden');
  if (!name) { errBox.textContent = 'Enter the hotel name.'; errBox.classList.remove('hidden'); return; }
  const btn = $('nh-create');
  btn.textContent = 'Adding…'; btn.disabled = true;
  const { data, error } = await client.from('properties')
    .insert({ name, address: address || null, total_rooms: isFinite(total) && total > 0 ? total : 0 })
    .select('id, name').single();
  btn.textContent = 'Add hotel'; btn.disabled = false;
  if (error) { errBox.textContent = error.message; errBox.classList.remove('hidden'); return; }
  await loadAll();
  openModal(`
    <h3>Hotel added ✓</h3>
    <p style="font-size:14px;color:#475569">${esc(data.name)} is created and already shows in Overview and Rooms Status. Next, add its room numbers so rooms can be reported down.</p>
    <div class="modal-actions">
      <button class="btn-secondary" onclick="closeModal()">Later</button>
      <button class="btn-primary" id="nh-fixrooms">Add room list now</button>
    </div>`);
  $('nh-fixrooms').onclick = () => openFixRoomsModal(data.id);
}

async function toggleAccess(cb) {
  const uid = cb.dataset.accUser, pid = cb.dataset.accProp;
  const pr = (adminProfiles || []).find(x => x.id === uid);
  if (!pr) return;
  let ids = profileAccessIds(pr);
  if (cb.checked) {
    if (!ids.includes(pid)) ids.push(pid);
  } else {
    if (ids.length <= 1) {
      alert('They need at least one hotel — unticking their last one would lock them out of the app.');
      cb.checked = true; return;
    }
    ids = ids.filter(x => x !== pid);
  }
  // Keep the set in the hotels' display order; property_id = primary = first.
  ids.sort((a, b) => properties.findIndex(p => p.id === a) - properties.findIndex(p => p.id === b));
  const allCbs = document.querySelectorAll('[data-acc-user]'); allCbs.forEach(x => x.disabled = true);
  const { error } = await client.from('profiles')
    .update({ property_ids: ids, property_id: ids[0] }).eq('id', uid);
  allCbs.forEach(x => x.disabled = false);
  if (error) { alert(error.message); cb.checked = !cb.checked; return; }
  pr.property_ids = ids; pr.property_id = ids[0];
  const saved = $('access-saved');
  if (saved) saved.textContent = '✓ Saved — ' + (pr.name || pr.email) + ' now has ' + ids.length + ' hotel' + (ids.length === 1 ? '' : 's') + '.';
}

/* ---------- HISTORY ---------- */
function viewHistory() {
  const propSel = canPickProp()
    ? `<select id="f-histprop" aria-label="Property">${['<option value="all">' + allPropsLabel() + '</option>'].concat(properties.map(p => `<option value="${p.id}" ${f.histProperty === p.id ? 'selected' : ''}>${esc(p.name)}</option>`)).join('')}</select>`
    : '';
  const list = historyRows.filter(h =>
    (f.histProperty === 'all' || h.property_id === f.histProperty) &&
    (!f.histSearch || String(h.room_number || '').toLowerCase().includes(f.histSearch.toLowerCase()) ||
      (h.details || '').toLowerCase().includes(f.histSearch.toLowerCase())));
  const rows = list.map(h => `
    <div class="hist-row">
      <div class="hist-top"><span class="hist-room">${h.room_number ? 'Room ' + esc(h.room_number) : esc(propName(h.property_id))}</span><span class="hist-time">${fmtDateTime(h.created_at)}</span></div>
      <div class="hist-details">${esc(h.details || h.event_type)}</div>
      <div class="hist-by">${esc(h.created_by || '')}</div>
    </div>`).join('');
  return `
    <div class="section-head"><h2>History</h2></div>
    <div class="export-row">
      <button class="btn-secondary" id="exp-rooms">⬇ Rooms CSV</button>
      <button class="btn-secondary" id="exp-orders">⬇ Orders CSV</button>
    </div>
    <div class="filter-bar">${propSel}
    <input type="search" id="f-histsearch" aria-label="Search history" placeholder="Search room or details…" value="${esc(f.histSearch)}"></div>
    ${rows || '<div class="empty">No history yet.</div>'}`;
}

/* ---------- CSV ---------- */
function downloadCSV(name, rows) {
  const cell = v => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
  const csv = rows.map(r => r.map(cell).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function exportRooms() {
  downloadCSV('hotelops-rooms.csv', [['Property', 'Room', 'Status', 'Notes'],
    ...rooms.map(r => [propName(r.property_id), r.room_number, r.status, r.notes || ''])]);
}
function exportOrders() {
  downloadCSV('hotelops-orders.csv', [['Property', 'Room', 'Title', 'Priority', 'Status', 'Assigned to', 'Expected return', 'Cost', 'Created', 'Created by'],
    ...orders.map(o => [propName(o.property_id), roomLabel(o), o.title, o.priority, o.status, o.assigned_to || '', o.expected_return_date || '', o.cost != null && o.cost !== '' ? o.cost : '', o.created_at, o.created_by || ''])]);
}

/* ---------- MODAL ---------- */
function openModal(html) { $('modal-box').innerHTML = html; $('modal-overlay').classList.remove('hidden'); }
function closeModal() { $('modal-overlay').classList.add('hidden'); }
window.closeModal = closeModal;

/* ---------- EVENT BINDING ---------- */
function bindView() {
  document.querySelectorAll('.prop-card').forEach(c => c.onclick = () => {
    f.property = c.dataset.prop; f.roomStatus = 'all'; f.roomSearch = ''; switchTab('rooms');
  });
  const fp = $('f-property'); if (fp) fp.onchange = () => { f.property = fp.value; render(); };
  const fs = $('f-search'); if (fs) fs.oninput = () => { f.roomSearch = fs.value; render(); if ($('f-search')) { $('f-search').focus(); $('f-search').setSelectionRange(999, 999); } };
  document.querySelectorAll('[data-rs]').forEach(b => b.onclick = () => { f.roomStatus = b.dataset.rs; render(); });
  document.querySelectorAll('.room-trow').forEach(r => r.onclick = e => {
    openRoomModal(r.dataset.room);
  });
  const arb = $('add-room-btn'); if (arb) arb.onclick = openAddRoom;
  const nob = $('new-order-btn'); if (nob) nob.onclick = openNewOrder;
  const frb = $('fix-rooms-btn'); if (frb) frb.onclick = openFixRooms;
  const rdb = $('report-down-btn'); if (rdb) rdb.onclick = openReportDown;
  const fabr = $('fab-room'); if (fabr) fabr.onclick = openAddRoom;
  const fabo = $('fab-order'); if (fabo) fabo.onclick = openNewOrder;
  const fop = $('f-orderprop'); if (fop) fop.onchange = () => { f.orderProperty = fop.value; render(); };
  document.querySelectorAll('[data-os]').forEach(b => b.onclick = () => { f.orderStatus = b.dataset.os; render(); });
  document.querySelectorAll('[data-move]').forEach(b => b.onclick = () => { if (b.disabled) return; b.disabled = true; moveOrder(b.dataset.move, b.dataset.to); });
  document.querySelectorAll('[data-complete]').forEach(b => b.onclick = () => openCompleteOrder(b.dataset.complete));
  document.querySelectorAll('img[data-photo]').forEach(async img => {
    const url = await signedPhotoUrl(img.dataset.photo);
    if (!url) return;
    img.src = url; img.style.display = '';
    img.onclick = e => { e.stopPropagation(); openPhotoModal(url); };
  });
  document.querySelectorAll('[data-alert-room]').forEach(el => el.onclick = () => {
    f.property = el.dataset.alertProp; f.roomStatus = 'maintenance'; f.roomSearch = ''; switchTab('rooms');
  });
  document.querySelectorAll('.team-row').forEach(r => r.onclick = () => {
    switchTab('rooms');
  });
  const amc = $('am-create'); if (amc) amc.onclick = createManagerAccount;
  const nhc = $('nh-create'); if (nhc) nhc.onclick = createHotel;
  document.querySelectorAll('[data-acc-user]').forEach(cb => cb.onchange = () => toggleAccess(cb));
  document.querySelectorAll('[data-fixrooms]').forEach(b => b.onclick = () => openFixRoomsModal(b.dataset.fixrooms));
  const fhp = $('f-histprop'); if (fhp) fhp.onchange = () => { f.histProperty = fhp.value; render(); };
  const fhs = $('f-histsearch'); if (fhs) fhs.oninput = () => { f.histSearch = fhs.value; render(); if ($('f-histsearch')) { $('f-histsearch').focus(); $('f-histsearch').setSelectionRange(999, 999); } };
  const er = $('exp-rooms'); if (er) er.onclick = exportRooms;
  const eo = $('exp-orders'); if (eo) eo.onclick = exportOrders;
}

init();
