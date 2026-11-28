/* Audubon Scan Steel App: access only with the owner's approval.
   Every account is a pending request until an admin approves it (Supabase: app_users, app_admins).
   The shape tables ship encrypted (AES-256-GCM); the key is in app_secrets, readable only by
   approved users. Without approval the app cannot load any shape, so copying its files gets nothing.
   Locked mode is on when js/config.js sets window.APP_CONFIG (the public build); a local
   development copy with the plain data/*.json files runs unlocked.
   Sign-in uses Supabase Auth's REST API directly (no library), so the app works offline once a
   approved user has signed in: the key is kept on the device and checked again when online
   (revoked users lose it at the next check; offline use is allowed for 14 days since the last check). */
(function () {
  const C = window.APP_CONFIG;
  const Auth = { locked: !!C };
  window.Auth = Auth;
  if (!C) return;
  const OFFLINE_DAYS = 14, LS = 'audubon.session', LK = 'audubon.key';
  const store = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };
  const here = () => location.origin + location.pathname;
  async function api(path, opt = {}, token) {
    const h = { apikey: C.key, 'Content-Type': 'application/json', ...(opt.headers || {}) };
    if (token) h.Authorization = 'Bearer ' + token;
    const r = await fetch(C.url + path, { ...opt, headers: h });
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
    if (!r.ok) throw new Error((j && (j.msg || j.error_description || j.message || j.error)) || ('HTTP ' + r.status));
    return j;
  }
  // session --------------------------------------------------------------
  const keep = s => { if (s && s.access_token) store.set(LS, { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: Date.now() / 1000 + (s.expires_in || 3600) - 60, user: s.user || null }); };
  async function session() {
    let s = store.get(LS); if (!s) return null;
    if (s.expires_at < Date.now() / 1000) {
      try { const n = await api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: s.refresh_token }) }); keep(n); s = store.get(LS); }
      catch (e) { if (navigator.onLine) { store.set(LS, null); return null; } }
    }
    return s;
  }
  // links from Supabase emails (confirm account, reset password) land here with the session in the hash
  let recovering = false;
  if (location.hash.includes('access_token=')) {
    const q = new URLSearchParams(location.hash.slice(1));
    keep({ access_token: q.get('access_token'), refresh_token: q.get('refresh_token'), expires_in: +q.get('expires_in') || 3600 });
    recovering = q.get('type') === 'recovery';
    history.replaceState(null, '', here());
  }
  // the gate -------------------------------------------------------------
  const css = `#gate{position:fixed;inset:0;z-index:50;background:var(--bg,#fff);display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:6vh 16px}
#gate .card{width:min(440px,100%);border:1px solid var(--line,#d5dbec);border-radius:10px;padding:22px 22px 18px;background:var(--bg,#fff)}
#gate h2{font:600 24px "Space Grotesk",Inter,sans-serif;margin:0 0 4px}#gate p{margin:6px 0 12px;color:var(--mute,#4a5470);font-size:14px}
#gate .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}#gate .err{color:#c62828;font-size:14px;min-height:20px}
#gate a{color:var(--co,#1240e0);cursor:pointer;font-size:14px}
#admin table{width:100%;border-collapse:collapse;font-size:14px}#admin td,#admin th{padding:6px 4px;border-bottom:1px solid var(--line,#d5dbec);text-align:left}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  let gate = null;
  const show = html => { if (!gate) { gate = document.createElement('div'); gate.id = 'gate'; document.body.appendChild(gate); } gate.innerHTML = `<div class="card"><h2>Audubon Scan Steel App</h2>${html}</div>`; return gate; };
  const hide = () => { if (gate) { gate.remove(); gate = null; } };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function signInForm(msg) {
    const g = show(`<p>${esc(msg || 'Sign in to use the app. New users: create an account, then wait for the owner to approve it.')}</p>
      <label>Email<input id="gEmail" type="email" autocomplete="username"></label>
      <label>Password<input id="gPass" type="password" autocomplete="current-password"></label>
      <div class="err" id="gErr"></div>
      <div class="row"><button class="btn solid" id="gIn">Sign in</button><button class="btn" id="gUp">Create account</button></div>
      <p><a id="gForgot">Forgot password?</a></p>`);
    const v = () => [g.querySelector('#gEmail').value.trim(), g.querySelector('#gPass').value], err = t => g.querySelector('#gErr').textContent = t;
    g.querySelector('#gIn').onclick = async () => { const [email, password] = v(); try { keep(await api('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email, password }) })); start(); } catch (e) { err(e.message); } };
    g.querySelector('#gUp').onclick = async () => { const [email, password] = v(); if (password.length < 8) return err('Use a password of at least 8 characters.');
      try { const r = await api('/auth/v1/signup?redirect_to=' + encodeURIComponent(here()), { method: 'POST', body: JSON.stringify({ email, password }) });
        if (r && r.access_token) { keep(r); start(); } else signInForm('Account created. Confirm it from the email just sent to ' + email + ', then sign in. The owner then approves your access.'); } catch (e) { err(e.message); } };
    g.querySelector('#gForgot').onclick = async () => { const [email] = v(); if (!email) return err('Type your email first.');
      try { await api('/auth/v1/recover?redirect_to=' + encodeURIComponent(here()), { method: 'POST', body: JSON.stringify({ email }) }); err(''); signInForm('A link to set a new password was sent to ' + email + '.'); } catch (e) { err(e.message); } };
  }
  function newPasswordForm(s) {
    const g = show(`<p>Set a new password.</p><label>New password<input id="gNew" type="password" autocomplete="new-password"></label><div class="err" id="gErr"></div><div class="row"><button class="btn solid" id="gSet">Save</button></div>`);
    g.querySelector('#gSet').onclick = async () => { const p = g.querySelector('#gNew').value; if (p.length < 8) return g.querySelector('#gErr').textContent = 'At least 8 characters.';
      try { await api('/auth/v1/user', { method: 'PUT', body: JSON.stringify({ password: p }) }, s.access_token); recovering = false; start(); } catch (e) { g.querySelector('#gErr').textContent = e.message; } };
  }
  async function signOut() { const s = store.get(LS); if (s) try { await api('/auth/v1/logout', { method: 'POST' }, s.access_token); } catch (e) {} store.set(LS, null); store.set(LK, null); location.reload(); }
  Auth.signOut = signOut;
  // key and approval -----------------------------------------------------
  let resolveKey; const keyP = new Promise(r => resolveKey = r);
  Auth.unlock = () => keyP;
  async function importKey(b64) { const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']); }
  Auth.decrypt = async (key, buf) => { const b = new Uint8Array(buf), iv = b.slice(0, 12), ct = b.slice(12); return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct))); };
  async function start() {
    const s = await session();
    if (!s) return signInForm();
    if (recovering) return newPasswordForm(s);
    const cached = store.get(LK);
    if (!navigator.onLine) {
      if (cached && Date.now() - cached.checked < OFFLINE_DAYS * 864e5) { hide(); resolveKey(await importKey(cached.key)); return; }
      return show('<p>You are offline, and this device has not checked your access in the last ' + OFFLINE_DAYS + ' days. Connect to the internet and reopen the app.</p>');
    }
    try {
      const uid = JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub;
      const [me] = await api('/rest/v1/app_users?select=email,status&user_id=eq.' + uid, {}, s.access_token) || [];
      const admin = ((await api('/rest/v1/app_admins?select=user_id', {}, s.access_token)) || []).length > 0;
      Auth.isAdmin = admin; Auth.email = me ? me.email : '';
      if (!admin && (!me || me.status !== 'approved')) {
        store.set(LK, null);
        const g = show(`<p>${me && me.status === 'revoked' ? 'Access for ' + esc(me.email) + ' has been withdrawn by the owner.' : 'Your account (' + esc(me ? me.email : '') + ') is waiting for the owner\'s approval. You can use the app once it is approved.'}</p>
          <div class="row"><button class="btn solid" id="gChk">Check again</button><button class="btn" id="gOut">Sign out</button></div>`);
        g.querySelector('#gChk').onclick = start; g.querySelector('#gOut').onclick = signOut; return;
      }
      const [sec] = await api('/rest/v1/app_secrets?select=value&name=eq.shapes_key', {}, s.access_token) || [];
      if (!sec) throw new Error('The shape key could not be read.');
      store.set(LK, { key: sec.value, checked: Date.now() });
      hide(); bar(admin); resolveKey(await importKey(sec.value));
    } catch (e) {
      if (cached && Date.now() - cached.checked < OFFLINE_DAYS * 864e5) { hide(); resolveKey(await importKey(cached.key)); return; }
      const g = show(`<p>Could not check your access: ${esc(e.message)}</p><div class="row"><button class="btn solid" id="gChk">Try again</button><button class="btn" id="gOut">Sign out</button></div>`);
      g.querySelector('#gChk').onclick = start; g.querySelector('#gOut').onclick = signOut;
    }
  }
  // account strip and the owner's approval panel ---------------------------
  function bar(admin) {
    const h = document.querySelector('header'); if (!h || h.querySelector('.acct')) return;
    const d = document.createElement('p'); d.className = 'acct'; d.style.cssText = 'font-size:13px;margin-top:8px';
    d.innerHTML = `Signed in as ${esc(Auth.email || '')} · <a href="#" id="aOut" style="color:#fff">Sign out</a>${admin ? ' · <a href="#" id="aAdm" style="color:#fff">Approve users</a>' : ''}`;
    h.appendChild(d);
    d.querySelector('#aOut').onclick = e => { e.preventDefault(); signOut(); };
    if (admin) d.querySelector('#aAdm').onclick = e => { e.preventDefault(); adminPanel(); };
  }
  async function adminPanel() {
    const s = await session(); if (!s) return signInForm();
    const rows = await api('/rest/v1/app_users?select=user_id,email,status,requested_at,decided_at&order=status.asc,requested_at.desc', {}, s.access_token);
    const uid = JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub;
    const g = show(`<div id="admin"><p>Approve who may use the app. Pending requests are listed first.</p>
      <table><thead><tr><th>Email</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.email)}<br><span style="font-size:12px;color:var(--mute)">asked ${esc((r.requested_at || '').slice(0, 10))}</span></td><td>${esc(r.status)}</td>
      <td>${r.status !== 'approved' ? `<button class="btn" data-id="${esc(r.user_id)}" data-to="approved">Approve</button>` : ''}${r.status === 'approved' ? `<button class="btn" data-id="${esc(r.user_id)}" data-to="revoked">Revoke</button>` : ''}</td></tr>`).join('')}</tbody></table>
      <div class="err" id="gErr"></div><div class="row"><button class="btn solid" id="gDone">Done</button></div></div>`);
    g.querySelectorAll('button[data-id]').forEach(b => b.onclick = async () => {
      try { await api('/rest/v1/app_users?user_id=eq.' + b.dataset.id, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ status: b.dataset.to, decided_at: new Date().toISOString(), decided_by: uid }) }, s.access_token); adminPanel(); }
      catch (e) { g.querySelector('#gErr').textContent = e.message; } });
    g.querySelector('#gDone').onclick = hide;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
