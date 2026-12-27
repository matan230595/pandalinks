'use strict';
(() => {
  const $ = s => document.querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pl_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('pl_' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  const SOURCES = {
    youtube: { label: 'YouTube', c: '#ff0033', ph: 'YT' },
    x: { label: 'X', c: '#e7e9ea', ph: 'X' },
    instagram: { label: 'Instagram', c: '#e1306c', ph: 'IG' },
    tiktok: { label: 'TikTok', c: '#25f4ee', ph: 'TT' },
    vimeo: { label: 'Vimeo', c: '#1ab7ea', ph: 'V' },
    facebook: { label: 'Facebook', c: '#1877f2', ph: 'f' },
    web: { label: 'אתרים', c: '#9a9aa6', ph: 'WEB' },
  };
  const src = s => SOURCES[s] || SOURCES.web;

  const state = {
    links: [], meta: { categories: [], sources: [], actors: [], studios: [], total: 0 },
    f: { q: '', source: '', category: '', actor: '', studio: '', fav: false, unwatched: false, watched: false, minDur: 0, maxDur: 0, collection: 0, explain: '', seed: 1, sort: store.get('sort', 'new') },
    collections: [], tab: 'videos',
    view: store.get('view', 'grid'), current: null, preview: null, setup: false, methods: { pattern: false, passkey: false },
  };

  // ---------- tiny DOM builder (all text via textContent: no HTML injection) ----------
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }

  // ---------- API ----------
  const OFFLINE = 'pl-offline';
  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch(path, {
      method: opts.method || 'GET', credentials: 'same-origin',
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, keepalive: !!opts.keepalive,
      });
    } catch (netErr) {          // no network: only inside an unlocked session, and only if offline mode is on
      if ((opts.method || 'GET') === 'GET' && store.get('offline', false) && !$('#app').hidden && 'caches' in window) {
        const hit = await caches.open(OFFLINE).then(c => c.match(path)).catch(() => null);
        if (hit) { state.offlineNow = true; return hit.json(); }
      }
      throw new Error('אין חיבור לשרת');
    }
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && !path.startsWith('/api/login') && !path.startsWith('/api/password')) { showLock(); }
    if (!res.ok) { const e = new Error(data.error || `שגיאה ${res.status}`); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  let toastT;
  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
    clearTimeout(toastT); toastT = setTimeout(() => t.className = 'toast', 2600);
  }


  // ================= PATTERN PAD (3x3, like Android) =================
  function patternPad(el, onDone) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 300 300');
    const line = document.createElementNS(NS, 'polyline'); line.setAttribute('class', 'line'); svg.append(line);
    const dots = [];
    for (let i = 0; i < 9; i++) {
      const g = document.createElementNS(NS, 'g'); const cx = 50 + (i % 3) * 100, cy = 50 + Math.floor(i / 3) * 100;
      const o = document.createElementNS(NS, 'circle'); o.setAttribute('class', 'dot-o'); o.setAttribute('cx', cx); o.setAttribute('cy', cy); o.setAttribute('r', 26);
      const c = document.createElementNS(NS, 'circle'); c.setAttribute('class', 'dot-i'); c.setAttribute('cx', cx); c.setAttribute('cy', cy); c.setAttribute('r', 9);
      g.append(o, c); svg.append(g); dots.push({ g, cx, cy });
    }
    el.replaceChildren(svg);
    let seq = [], drawing = false, tail = null;
    const pt = e => { const r = svg.getBoundingClientRect(); return [(e.clientX - r.left) * 300 / r.width, (e.clientY - r.top) * 300 / r.height]; };
    const redraw = () => line.setAttribute('points', [...seq.map(i => `${dots[i].cx},${dots[i].cy}`), ...(tail ? [tail.join(',')] : [])].join(' '));
    const hit = ([x, y]) => {
      const i = dots.findIndex(d => Math.hypot(d.cx - x, d.cy - y) < 34);
      if (i < 0 || seq.includes(i)) return;
      if (seq.length) { // passing over a middle dot selects it too (as on Android)
        const a = seq[seq.length - 1], ax = a % 3, ay = Math.floor(a / 3), bx = i % 3, by = Math.floor(i / 3);
        if ((ax + bx) % 2 === 0 && (ay + by) % 2 === 0) { const mid = ((ay + by) / 2) * 3 + (ax + bx) / 2; if (!seq.includes(mid)) { seq.push(mid); dots[mid].g.classList.add('on'); } }
      }
      seq.push(i); dots[i].g.classList.add('on'); navigator.vibrate?.(8);
    };
    const reset = () => { seq = []; tail = null; dots.forEach(d => d.g.classList.remove('on')); el.classList.remove('bad', 'good'); redraw(); };
    svg.addEventListener('pointerdown', e => { e.preventDefault(); reset(); drawing = true; svg.setPointerCapture(e.pointerId); hit(pt(e)); redraw(); });
    svg.addEventListener('pointermove', e => { if (!drawing) return; const p = pt(e); hit(p); tail = p; redraw(); });
    const end = () => { if (!drawing) return; drawing = false; tail = null; redraw(); if (seq.length) onDone(seq.slice()); };
    svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
    return {
      reset,
      flash(kind) { el.classList.add(kind); if (kind === 'bad') navigator.vibrate?.([30, 40, 30]); setTimeout(reset, kind === 'bad' ? 700 : 400); },
    };
  }

  // ================= FACE ID / PASSKEYS (WebAuthn) =================
  const B64 = {
    enc: buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
    dec: s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0)),
  };
  const canPasskey = () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);
  function deviceName() {
    const ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone'; if (/iPad|Macintosh.*Mobile/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return 'Android'; if (/Windows/.test(ua)) return 'Windows'; if (/Mac/.test(ua)) return 'Mac';
    return 'מכשיר';
  }
  function faceLabel() { const n = deviceName(); return n === 'iPhone' || n === 'iPad' ? 'Face ID' : n === 'Android' ? 'טביעת אצבע / פנים' : n === 'Windows' ? 'Windows Hello' : 'Touch ID'; }

  async function faceLogin() {
    const o = await api('/api/webauthn/login/options', { method: 'POST', body: {} });
    const cred = await navigator.credentials.get({ publicKey: {
      challenge: B64.dec(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: 'required',
      allowCredentials: o.allowCredentials.map(c => ({ type: 'public-key', id: B64.dec(c.id) })),
    } });
    const r = cred.response;
    await api('/api/webauthn/login', { method: 'POST', body: { id: B64.enc(cred.rawId), clientDataJSON: B64.enc(r.clientDataJSON), authenticatorData: B64.enc(r.authenticatorData), signature: B64.enc(r.signature) } });
  }

  async function faceRegister() {
    const o = await api('/api/webauthn/register/options', { method: 'POST', body: {} });
    const cred = await navigator.credentials.create({ publicKey: {
      ...o, challenge: B64.dec(o.challenge), user: { ...o.user, id: B64.dec(o.user.id) },
      excludeCredentials: o.excludeCredentials.map(c => ({ type: 'public-key', id: B64.dec(c.id) })),
    } });
    const r = cred.response;
    if (typeof r.getPublicKey !== 'function' || !r.getPublicKey()) throw new Error('הדפדפן הזה לא תומך. עדכן את הדפדפן או את מערכת ההפעלה.');
    await api('/api/webauthn/register', { method: 'POST', body: {
      id: B64.enc(cred.rawId), clientDataJSON: B64.enc(r.clientDataJSON), publicKey: B64.enc(r.getPublicKey()),
      alg: r.getPublicKeyAlgorithm(), authenticatorData: r.getAuthenticatorData ? B64.enc(r.getAuthenticatorData()) : undefined, name: deviceName(),
    } });
  }
  const webauthnError = e => e?.name === 'NotAllowedError' ? 'בוטל או שפג הזמן' : e?.name === 'InvalidStateError' ? 'המכשיר הזה כבר רשום' : (e?.message || 'שגיאה');

  // ================= LOCK SCREEN =================
  let coreAnim = null;
  function startCore() {
    const cv = $('#core'); const ctx = cv.getContext('2d');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pts = [];
    const N = 520;
    for (let i = 0; i < N; i++) { // fibonacci sphere
      const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), th = i * 2.399963;
      pts.push([Math.cos(th) * r, y, Math.sin(th) * r, 0]);
    }
    const rings = [];
    for (let k = 0; k < 3; k++) for (let i = 0; i < 160; i++) {
      const a = (i / 160) * Math.PI * 2;
      rings.push([Math.cos(a) * 1.55, Math.sin(a) * 1.55, 0, k + 1]);
    }
    const dust = Array.from({ length: 90 }, () => [Math.random(), Math.random(), Math.random() * 0.6 + 0.2]);
    let w, hgt, dpr;
    const resize = () => { dpr = Math.min(devicePixelRatio || 1, 2); w = cv.width = innerWidth * dpr; hgt = cv.height = innerHeight * dpr; };
    resize(); addEventListener('resize', resize);
    let t0 = performance.now(); let mx = 0, my = 0;
    addEventListener('pointermove', e => { mx = (e.clientX / innerWidth - .5); my = (e.clientY / innerHeight - .5); });

    function rot(p, ax, ay, az) {
      let [x, y, z] = p;
      let c = Math.cos(ax), s = Math.sin(ax); [y, z] = [y * c - z * s, y * s + z * c];
      c = Math.cos(ay); s = Math.sin(ay); [x, z] = [x * c + z * s, -x * s + z * c];
      c = Math.cos(az); s = Math.sin(az); [x, y] = [x * c - y * s, x * s + y * c];
      return [x, y, z];
    }
    function frame(now) {
      const t = (now - t0) / 1000;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(3,3,4,0.34)'; ctx.fillRect(0, 0, w, hgt);
      const cx = w / 2, cy = hgt * (innerWidth < 640 ? 0.30 : 0.5), R = Math.min(w, hgt) * (innerWidth < 640 ? 0.25 : 0.22);
      const pulse = 1 + Math.sin(t * 1.6) * 0.025;
      ctx.globalCompositeOperation = 'lighter';
      // dust
      for (const d of dust) {
        const x = ((d[0] + t * 0.004 * d[2]) % 1) * w, y = ((d[1] - t * 0.01 * d[2] + 1) % 1) * hgt;
        ctx.fillStyle = `rgba(255,60,90,${0.10 * d[2]})`; ctx.fillRect(x, y, 2 * dpr, 2 * dpr);
      }
      // core sphere
      for (const p of pts) {
        const [x, y, z] = rot(p, t * 0.21 + my * 0.6, t * 0.33 + mx * 0.8, 0);
        const persp = 2.6 / (2.6 - z);
        const sx = cx + x * R * persp * pulse, sy = cy + y * R * persp * pulse;
        const a = 0.18 + (z + 1) * 0.36;
        const sz = (0.7 + (z + 1) * 0.9) * dpr;
        ctx.fillStyle = `rgba(255,${40 + (z + 1) * 40 | 0},${70 + (z + 1) * 20 | 0},${a})`;
        ctx.fillRect(sx - sz / 2, sy - sz / 2, sz, sz);
      }
      // orbit rings
      for (const p of rings) {
        const k = p[3];
        const [x, y, z] = rot(p, 1.1 + k * 0.55 + t * 0.12 * k, t * (0.18 + k * 0.07), k * 0.9);
        const persp = 2.6 / (2.6 - z * 0.6);
        const sx = cx + x * R * persp, sy = cy + y * R * persp;
        ctx.fillStyle = `rgba(255,31,75,${0.10 + (z + 1.6) * 0.12})`;
        const sz = 1.4 * dpr; ctx.fillRect(sx, sy, sz, sz);
      }
      // glow
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.6);
      g.addColorStop(0, `rgba(255,31,75,${0.10 + Math.sin(t * 1.6) * 0.03})`); g.addColorStop(1, 'rgba(255,31,75,0)');
      ctx.fillStyle = g; ctx.fillRect(cx - R * 2, cy - R * 2, R * 4, R * 4);
      if (!reduce) coreAnim = requestAnimationFrame(frame);
    }
    cancelAnimationFrame(coreAnim);
    coreAnim = requestAnimationFrame(frame);
  }
  function stopCore() { cancelAnimationFrame(coreAnim); coreAnim = null; }

  function showLock(opts = {}) {
    if (opts.setup !== undefined) state.setup = opts.setup;
    const lock = $('#lock');
    lock.hidden = false; lock.classList.remove('unlocking');
    $('#app').hidden = true;
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    $('#player').replaceChildren(); $('#grid').replaceChildren(); $('#resumeGrid').replaceChildren(); $('#tonightPick').replaceChildren(); $('#rails').replaceChildren(); $('#clean').hidden = true; $('#cleanStack').replaceChildren(); document.body.style.overflow = '';
    wipeOffline();
    if (!$('#feed').hidden) closeFeed();
    $('#pw2').hidden = !state.setup; $('#pw2').required = state.setup;
    $('#pw').autocomplete = state.setup ? 'new-password' : 'current-password';
    $('#lockBtn').textContent = state.setup ? 'יצירת סיסמה וכניסה' : 'כניסה';
    $('#lockSub').textContent = state.setup ? 'הגדרת סיסמה ראשונה — לפחות 8 תווים' : 'הספרייה הפרטית שלך';
    $('#lockErr').textContent = ''; $('#pw').value = ''; $('#pw2').value = '';
    startCore();
    setLockMode(!state.setup && state.methods.pattern && store.get('lockMode', 'pattern') === 'pattern' ? 'pattern' : 'password');
  }

  let lockPad = null;
  function setLockMode(mode) {
    const m = state.methods, isPat = mode === 'pattern';
    $('#lockForm').hidden = isPat; $('#patternLock').hidden = !isPat;
    const face = !state.setup && m.passkey && canPasskey();
    $('#btnFace').hidden = !face; $('#faceLabel').textContent = faceLabel();
    $('#btnPatternMode').hidden = state.setup || !m.pattern || isPat;
    $('#btnPwMode').hidden = !isPat;
    $('#quick').hidden = $('#btnFace').hidden && $('#btnPatternMode').hidden && $('#btnPwMode').hidden;
    $('#patternErr').textContent = '';
    if (isPat) {
      lockPad = patternPad($('#patternPad'), async seq => {
        try { await api('/api/login', { method: 'POST', body: { pattern: seq } }); lockPad.flash('good'); store.set('lockMode', 'pattern'); unlocked(); }
        catch (err) { lockPad.flash('bad'); $('#patternErr').textContent = err.message; }
      });
    } else setTimeout(() => $('#pw').focus(), 50);
  }
  function unlocked() {
    state.setup = false;
    const lk = $('#lock');
    if (!motionOK() || !CSS.supports('mask', 'radial-gradient(circle, transparent 1%, #000 2%)')) {
      lk.classList.add('unlocking'); setTimeout(() => { lk.hidden = true; stopCore(); }, 520);
    } else {
      // camera-aperture reveal, centred on the lock panel
      const r = $('.lock-panel').getBoundingClientRect();
      lk.style.setProperty('--ix', (r.left + r.width / 2) + 'px'); lk.style.setProperty('--iy', (r.top + r.height / 2) + 'px');
      lk.classList.add('iris'); void lk.offsetWidth; lk.classList.add('open');
      $('#app').classList.add('revealing');
      setTimeout(() => { lk.hidden = true; lk.classList.remove('iris', 'open'); stopCore(); $('#app').classList.remove('revealing'); }, 760);
    }
    return enterApp();
  }
  $('#btnPatternMode').addEventListener('click', () => setLockMode('pattern'));
  $('#btnPwMode').addEventListener('click', () => { store.set('lockMode', 'password'); setLockMode('password'); });
  $('#btnFace').addEventListener('click', async () => {
    const b = $('#btnFace'); b.disabled = true; $('#lockErr').textContent = ''; $('#patternErr').textContent = '';
    try { await faceLogin(); unlocked(); }
    catch (e) { const msg = webauthnError(e); if ($('#patternLock').hidden) lockError(msg); else $('#patternErr').textContent = msg; }
    finally { b.disabled = false; }
  });

  $('#lockForm').addEventListener('submit', async e => {
    e.preventDefault();
    const pw = $('#pw').value; const btn = $('#lockBtn');
    $('#lockErr').textContent = '';
    if (state.setup) {
      if (pw.length < 8) return lockError('לפחות 8 תווים');
      if (pw !== $('#pw2').value) return lockError('הסיסמאות לא תואמות');
    }
    btn.disabled = true;
    try {
      await api(state.setup ? '/api/setup' : '/api/login', { method: 'POST', body: { password: pw } });
      await unlocked();
    } catch (err) { lockError(err.message); }
    finally { btn.disabled = false; }
  });
  function lockError(msg) {
    $('#lockErr').textContent = msg;
    const p = document.querySelector('.lock-panel'); p.classList.remove('shake'); void p.offsetWidth; p.classList.add('shake');
    $('#pw').select();
  }

  function wipeOffline() { try { if ('caches' in window) caches.delete(OFFLINE); } catch { /* ignore */ } state.offlineNow = false; }
  async function lockNow() {
    try { await api('/api/logout', { method: 'POST', body: {}, keepalive: true }); } catch { /* ignore */ }
    try { const st = await api('/api/state'); state.methods = { pattern: st.pattern, passkey: st.passkey }; } catch { /* keep */ }
    showLock({ setup: false });
  }

  // idle auto-lock
  let lastActive = Date.now();
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(ev => addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true }));
  setInterval(() => {
    const mins = Number(store.get('idle', 15));
    if (!mins || $('#app').hidden) return;
    if (Date.now() - lastActive > mins * 60000) lockNow();
  }, 20000);

  // ================= APP =================
  async function enterApp() {
    $('#app').hidden = false;
    applyView();
    await reload();
    const hash = location.hash;
    if (hash.startsWith('#add=')) {
      const val = decodeURIComponent(hash.slice(5));
      history.replaceState(null, '', location.pathname);
      $('#addUrl').value = val;
      doPreview();
    }
  }

  async function reload() {
    state.offlineNow = false;
    if (!state.links.length) $('#grid').replaceChildren(...Array.from({ length: 8 }, () => h('div', { class: 'card skel' }, h('span', { class: 'thumb' }), h('span', { class: 'card-body' }, h('i'), h('i')))));
    const [l, m, c] = await Promise.all([api('/api/links'), api('/api/meta'), api('/api/collections').catch(() => ({ collections: [] }))]);
    state.links = l.links; state.meta = m; state.collections = c.collections || [];
    renderFilters(); render(); renderTab();
    if (state.offlineNow) toast('אין חיבור — מוצג העותק השמור במכשיר');
    else saveOffline();
  }

  function renderFilters() {
    const counts = Object.fromEntries(state.meta.sources.map(s => [s.source, s.n]));
    const chips = [h('button', { class: 'chip', role: 'tab', 'aria-selected': String(!state.f.source), onclick: () => setF('source', '') },
      'הכל', h('span', { class: 'n', text: state.meta.total }))];
    for (const [k, s] of Object.entries(SOURCES)) {
      if (!counts[k]) continue;
      chips.push(h('button', { class: 'chip', role: 'tab', 'aria-selected': String(state.f.source === k), onclick: () => setF('source', state.f.source === k ? '' : k) },
        h('span', { class: 'dot', style: { '--c': s.c } }), s.label, h('span', { class: 'n', text: counts[k] })));
    }
    $('#sourceChips').replaceChildren(...chips);
    const cat = $('#catFilter');
    cat.replaceChildren(h('option', { value: '' }, 'כל הקטגוריות'),
      ...state.meta.categories.map(c => h('option', { value: c.category, selected: c.category === state.f.category }, `${c.category} (${c.n})`)));
    $('#catList').replaceChildren(...state.meta.categories.map(c => h('option', { value: c.category })));
    const actors = state.meta.actors || [], studios = state.meta.studios || [];
    $('#actorFilter').hidden = !actors.length; $('#studioFilter').hidden = !studios.length;
    $('#actorFilter').replaceChildren(h('option', { value: '' }, 'כל השחקנים'),
      ...actors.map(a => h('option', { value: a.actor, selected: a.actor === state.f.actor }, `${a.actor} (${a.n})`)));
    $('#studioFilter').replaceChildren(h('option', { value: '' }, 'כל חברות ההפקה'),
      ...studios.map(a => h('option', { value: a.studio, selected: a.studio === state.f.studio }, `${a.studio} (${a.n})`)));
    $('#actorList').replaceChildren(...actors.map(a => h('option', { value: a.actor })));
    $('#studioList').replaceChildren(...studios.map(a => h('option', { value: a.studio })));
    $('#sort').value = state.f.sort;
    $('#fFav').setAttribute('aria-pressed', String(state.f.fav)); $('#fUnwatched').setAttribute('aria-pressed', String(state.f.unwatched));
    renderActive();
    $('#count').textContent = state.meta.total ? `${state.meta.total} קישורים` : '';
  }

  function renderActive() {
    const f = state.f, chips = [];
    const chip = (label, clear) => chips.push(h('button', { type: 'button', class: 'afchip', onclick: () => { clear(); renderFilters(); render(); } }, label, h('b', { text: ' ✕' })));
    if (f.explain) chips.push(h('span', { class: 'afexplain', text: '✨ ' + f.explain }));
    if (f.collection) { const c = state.collections.find(x => x.id === f.collection); chip('📁 ' + (c ? c.name : 'אוסף'), () => { f.collection = 0; }); }
    if (f.watched) chip('✓ רק שנצפו', () => { f.watched = false; });
    if (f.minDur) chip('לפחות ' + fmtDur(f.minDur), () => { f.minDur = 0; });
    if (f.maxDur) chip('עד ' + fmtDur(f.maxDur), () => { f.maxDur = 0; });
    if (f.actor) chip('🎭 ' + f.actor, () => { f.actor = ''; });
    if (f.studio) chip('🎬 ' + f.studio, () => { f.studio = ''; });
    const any = chips.length || f.q || f.source || f.category || f.fav || f.unwatched;
    if (any) chips.push(h('button', { type: 'button', class: 'afchip clear', onclick: clearFilters }, 'נקה הכל'));
    $('#activeFilters').hidden = !chips.length; $('#activeFilters').replaceChildren(...chips);
  }
  function clearFilters() {
    Object.assign(state.f, { q: '', source: '', category: '', actor: '', studio: '', fav: false, unwatched: false, watched: false, minDur: 0, maxDur: 0, collection: 0, explain: '' });
    $('#search').value = ''; renderFilters(); render();
  }
  function setF(k, v) { state.f[k] = v; if (k !== 'explain') state.f.explain = ''; if (k === 'sort') store.set('sort', v); renderFilters(); render(); }

  function filtered() {
    const f = state.f; const q = f.q.trim().toLowerCase();
    let arr = state.links.filter(l =>
      (!f.source || l.source === f.source) && (!f.category || l.category === f.category) &&
      (!f.actor || (l.actors || []).includes(f.actor)) && (!f.studio || l.studio === f.studio) &&
      (!f.fav || l.favorite) && (!f.unwatched || !l.watched) && (!f.watched || l.watched) &&
      (!f.collection || (l.collections || []).includes(f.collection)) &&
      (!f.minDur || (l.duration && l.duration >= f.minDur)) && (!f.maxDur || (l.duration && l.duration <= f.maxDur)) &&
      (!q || [l.title, l.description, l.author, l.category, l.notes, l.url, l.siteName, l.studio, ...(l.tags || []), ...(l.actors || [])].some(s => s && s.toLowerCase().includes(q))));
    if (f.sort === 'old') arr = arr.slice().sort((a, b) => a.createdAt - b.createdAt);
    else if (f.sort === 'title') arr = arr.slice().sort((a, b) => (a.title || '').localeCompare(b.title || '', 'he'));
    else if (f.sort === 'random') { const r = x => { let t = (x * 2654435761 + f.seed * 40503) >>> 0; t ^= t >>> 15; t = Math.imul(t, 2246822519) >>> 0; return t ^ (t >>> 13); }; arr = arr.slice().sort((a, b) => r(a.id) - r(b.id)); }
    else arr = arr.slice().sort((a, b) => b.createdAt - a.createdAt);
    return arr;
  }

  const fmtDur = s => { if (!s) return ''; s = Math.round(s); const m = Math.floor(s / 60), r = s % 60; return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };
  const fmtDate = ms => new Date(ms).toLocaleDateString('he-IL', { day: 'numeric', month: 'short', year: '2-digit' });

  function thumbEl(l, cls = 'thumb') {
    const s = src(l.source);
    const box = h('span', { class: cls, style: { '--c': s.c } });
    const ph = h('span', { class: 'ph', text: s.ph });
    if (l.thumbnail) {
      const img = h('img', { src: l.thumbnail, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', draggable: 'false' });
      img.addEventListener('error', () => img.replaceWith(ph));
      box.append(img);
      revealable(box, l);
    } else box.append(ph);
    if (l.embed?.type === 'video' && cls === 'thumb') hoverPreview(box, l);
    return box;
  }

  // ---------- blur: hover reveals (desktop, CSS); long-press 250ms reveals (touch); moving the finger cancels ----------
  let suppressClick = 0;
  // ---------- 3-second silent preview: hover (desktop) or long-press (touch); native video files only ----------
  function startPreview(box, l) {
    if (box.querySelector('video.pv3') || !l.embed?.src) return;
    const v = h('video', { class: 'pv3', src: l.embed.src, muted: true, playsinline: true, preload: 'auto' });
    v.muted = true;
    const t0 = l.progress > 5 ? l.progress : (l.duration ? Math.min(l.duration * 0.15, 30) : 0);
    v.addEventListener('loadedmetadata', () => { try { v.currentTime = t0; } catch { /* */ } v.play().catch(() => {}); }, { once: true });
    v.addEventListener('timeupdate', () => { if (v.currentTime - t0 > 3) { try { v.currentTime = t0; } catch { /* */ } } });
    box.append(v); box.classList.add('previewing');
  }
  function stopPreview(box) { const v = box.querySelector('video.pv3'); if (v) { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); } box.classList.remove('previewing'); }
  function hoverPreview(box, l) {
    let t;
    box.addEventListener('pointerenter', e => { if (e.pointerType !== 'mouse') return; t = setTimeout(() => startPreview(box, l), 450); });
    box.addEventListener('pointerleave', e => { if (e.pointerType !== 'mouse') return; clearTimeout(t); stopPreview(box); });
  }
  function revealable(el, l) {
    let t = null, sx = 0, sy = 0, on = false;
    const end = () => { clearTimeout(t); t = null; if (on) { on = false; el.classList.remove('reveal'); stopPreview(el); suppressClick = Date.now(); } };
    el.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse') return;
      const canPv = l && l.embed?.type === 'video' && el.classList.contains('thumb');
      if (!document.body.classList.contains('blur') && !canPv) return;
      sx = e.clientX; sy = e.clientY;
      t = setTimeout(() => { on = true; el.classList.add('reveal'); if (canPv) startPreview(el, l); try { navigator.vibrate?.(15); } catch { /* */ } }, 250);
    });
    el.addEventListener('pointermove', e => { if (t && !on && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) { clearTimeout(t); t = null; } });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => el.addEventListener(ev, end));
    el.addEventListener('contextmenu', e => e.preventDefault());
  }
  document.addEventListener('contextmenu', e => { if (e.target.tagName === 'IMG') e.preventDefault(); });
  document.addEventListener('click', e => { if (Date.now() - suppressClick < 400) { e.preventDefault(); e.stopPropagation(); } }, true);

  const CAT_HUES = [350, 20, 45, 160, 195, 220, 265, 300];
  const catColor = c => { if (!c) return ''; let x = 0; for (const ch of c) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return `hsl(${CAT_HUES[x % CAT_HUES.length]} 85% 60%)`; };
  const isNew = l => !l.watched && Date.now() - l.createdAt < 48 * 3600e3;
  function card(l, i = 0) {
    const s = src(l.source);
    const t = thumbEl(l);
    t.append(...[
      h('span', { class: 'badge', style: { '--c': s.c } }, h('span', { class: 'dot' }), s.label),
      isNew(l) ? h('span', { class: 'new-mark', text: 'חדש' }) : null,
      l.embed?.type && l.embed.type !== 'none' ? h('span', { class: 'play', 'aria-hidden': 'true', text: '▶' }) : null,
      l.duration ? h('span', { class: 'dur', text: fmtDur(l.duration) }) : null,
      l.favorite ? h('span', { class: 'fav-mark', text: '★' }) : null,
      l.watched ? h('span', { class: 'seen-mark', text: '✓ נצפה' }) : null,
      !l.watched && l.progress > 5 && l.duration ? h('span', { class: 'progress', style: { '--p': Math.min(100, l.progress / l.duration * 100).toFixed(1) + '%' } }) : null,
    ].filter(Boolean));
    return h('button', { class: 'card' + (l.watched ? ' watched' : ''), style: { '--cc': catColor(l.category) || 'transparent', '--i': Math.min(i, 12) }, onclick: e => openDetail(l.id, e.currentTarget.querySelector('.thumb')), 'aria-label': l.title || l.url },
      t,
      h('span', { class: 'card-body' },
        h('h3', { text: l.title || l.url }),
        h('span', { class: 'sub' },
          l.category ? h('span', { class: 'cat', style: { color: catColor(l.category) }, text: l.category }) : null,
          l.actors?.length || l.studio ? h('span', { class: 'who', text: [l.actors?.slice(0, 2).join(', '), l.studio].filter(Boolean).join(' · ') })
            : l.author ? h('span', { text: l.author }) : h('span', { text: l.siteName || '' }),
          h('span', { text: '· ' + fmtDate(l.createdAt) })),
        l.tags?.length ? h('span', { class: 'tags' }, ...l.tags.slice(0, 4).map(t => h('span', { class: 'tag', text: '#' + t }))) : null,
      ));
  }

  function anyFilter() { const f = state.f; return !!(f.q || f.source || f.category || f.actor || f.studio || f.fav || f.unwatched || f.watched || f.minDur || f.maxDur || f.collection || f.explain); }
  function emptyState(icon, title, text, actions = []) {
    return h('div', { class: 'empty-card' }, h('div', { class: 'e-icon', text: icon }), h('h3', { text: title }), h('p', { text }),
      actions.length ? h('div', { class: 'row-btns' }, ...actions.map(([label, fn, primary]) => h('button', { type: 'button', class: 'btn' + (primary ? ' primary' : ''), onclick: fn }, label))) : null);
  }
  function rail(title, list, more) {
    if (!list.length) return null;
    return h('section', { class: 'rail' },
      h('div', { class: 'rail-head' }, h('h2', { text: title }), more ? h('button', { type: 'button', class: 'rail-more', onclick: more }, 'הצג הכל') : null),
      h('div', { class: 'rail-row' }, ...list.map((l, i) => card(l, i))));
  }
  function render() {
    const arr = filtered();
    const home = !anyFilter() && state.links.length >= 4 && state.f.sort !== 'random';
    const rails = $('#rails');
    if (home) {
      const resume = state.links.filter(l => !l.watched && l.progress > 5).sort((a, b) => (b.lastViewed || 0) - (a.lastViewed || 0)).slice(0, 15);
      let fresh = state.links.filter(l => !l.watched && Date.now() - l.createdAt < 7 * 86400e3).sort((a, b) => b.createdAt - a.createdAt).slice(0, 15);
      if (fresh.length < 3) fresh = state.links.filter(l => !l.watched).sort((a, b) => b.createdAt - a.createdAt).slice(0, 12);
      const favs = state.links.filter(l => l.favorite).sort((a, b) => b.createdAt - a.createdAt).slice(0, 15);
      rails.replaceChildren(...[
        rail('▶ להמשיך לצפות', resume, () => setTab('tonight')),
        rail('🆕 חדש אצלך', fresh, () => { setF('unwatched', true); }),
        rail('★ מועדפים', favs, () => { setF('fav', true); }),
      ].filter(Boolean));
    } else rails.replaceChildren();
    $('#allTitle').hidden = !(home && rails.childElementCount);
    $('#allTitle').textContent = `כל הסרטונים · ${arr.length}`;
    $('#grid').replaceChildren(...arr.map((l, i) => card(l, i)));
    const empty = $('#empty');
    if (!state.links.length) {
      empty.hidden = false;
      empty.replaceChildren(emptyState('🎬', 'הספרייה ריקה — בוא נתחיל', 'מעתיקים קישור לסרטון מ-X, אינסטגרם, יוטיוב, טיקטוק או כל אתר, ולוחצים ＋. אפשר גם לשתף ישר מהטלפון או לשלוח לבוט טלגרם.',
        [['＋ הדבק קישור', quickAdd, true], ['🤖 חבר בוט טלגרם', () => { $('#btnSettings').click(); setTimeout(() => $('#tgBox')?.scrollIntoView({ block: 'center' }), 200); }]]));
    } else if (!arr.length) {
      empty.hidden = false;
      empty.replaceChildren(emptyState('🔍', 'לא נמצא כלום', 'אין סרטונים שמתאימים לסינון הזה.',
        [['נקה סינון', clearFilters, true], ['✨ נסה חיפוש חכם', () => { $('#search').focus(); toast('כתוב בחופשיות ולחץ ✨'); }]]));
    } else empty.hidden = true;
  }

  function applyView() {
    $('#grid').classList.toggle('list', state.view === 'list');
    $('#btnView').textContent = state.view === 'list' ? '▦' : '☰';
  }

  // ---------- filters wiring ----------
  let qT;
  $('#search').addEventListener('input', e => { clearTimeout(qT); qT = setTimeout(() => setF('q', e.target.value), 120); });
  $('#searchForm').addEventListener('submit', async e => {
    e.preventDefault();
    const q = $('#search').value.trim(); if (!q) return;
    const b = $('#btnAISearch'); b.disabled = true; b.textContent = '…';
    try {
      const { filters: x, used } = await api('/api/ai/search', { method: 'POST', body: { q } });
      Object.assign(state.f, { q: x.text || '', source: x.source, category: x.category, actor: x.actor, studio: x.studio, fav: x.fav, unwatched: x.unwatched,
        watched: x.watched, minDur: x.minDuration, maxDur: x.maxDuration, explain: x.explain || q, seed: Date.now() % 100000 });
      if (x.tags?.length && !x.text) state.f.q = x.tags[0];
      if (x.sort) { state.f.sort = x.sort; }
      $('#search').value = state.f.q; renderFilters(); render();
      toast(`${filtered().length} תוצאות · ${used}`);
    } catch (err) { toast(err.status === 400 || /מפתח|key/i.test(err.message) ? 'לחיפוש חכם צריך מפתח AI בהגדרות' : err.message, true); }
    finally { b.disabled = false; b.textContent = '✨'; }
  });
  $('#catFilter').addEventListener('change', e => setF('category', e.target.value));
  $('#actorFilter').addEventListener('change', e => setF('actor', e.target.value));
  $('#studioFilter').addEventListener('change', e => setF('studio', e.target.value));
  $('#sort').addEventListener('change', e => { state.f.seed = Date.now() % 100000; setF('sort', e.target.value); });
  for (const [id, key] of [['#fFav', 'fav'], ['#fUnwatched', 'unwatched']]) {
    $(id).addEventListener('click', e => { const v = !state.f[key]; e.currentTarget.setAttribute('aria-pressed', String(v)); setF(key, v); });
  }
  $('#btnView').addEventListener('click', () => { state.view = state.view === 'list' ? 'grid' : 'list'; store.set('view', state.view); applyView(); });
  $('#btnLock').addEventListener('click', lockNow);
  $('#btnSettings').addEventListener('click', () => { $('#idleSel').value = String(store.get('idle', 15)); $('#settings').showModal(); });
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));

  // ================= ADD + PREVIEW =================
  const pv = $('#preview');
  $('#addForm').addEventListener('submit', e => { e.preventDefault(); doPreview(); });
  $('#addUrl').addEventListener('paste', () => setTimeout(doPreview, 30));

  let pvSeq = 0;
  async function doPreview() {
    const url = $('#addUrl').value.trim();
    if (!url) return;
    const seq = ++pvSeq;
    pv.hidden = false;
    pv.replaceChildren(h('div', { class: 'pv-loading' }, h('span', { class: 'spin' }), 'מושך פרטים מהקישור…'));
    $('#addBtn').disabled = true;
    try {
      const { preview, duplicate } = await api('/api/preview', { method: 'POST', body: { url } });
      if (seq !== pvSeq) return;
      state.preview = preview;
      renderPreview(preview, duplicate);
    } catch (e) {
      if (seq !== pvSeq) return;
      pv.replaceChildren(h('p', { class: 'pv-note warn', text: e.message }));
    } finally { $('#addBtn').disabled = false; }
  }

  function renderPreview(p, dup) {
    const s = src(p.source);
    const t = thumbEl({ ...p, thumbnail: p.thumbnail });
    t.append(h('span', { class: 'badge' }, h('span', { class: 'dot', style: { '--c': s.c } }), s.label));
    const notes = [];
    if (dup) notes.push(h('p', { class: 'pv-note warn' }, 'הקישור הזה כבר שמור. ', h('a', { href: '#', onclick: e => { e.preventDefault(); openDetail(dup.id); } }, 'פתח אותו')));
    if (p.status === 'partial') notes.push(h('p', { class: 'pv-note warn', text: 'חלק מהפרטים לא נמשכו מהמקור. אפשר להשלים ידנית.' }));
    notes.push(h('p', { class: 'pv-note', text: p.embed?.type && p.embed.type !== 'none' ? '▶ ניתן לצפייה בתוך המערכת' : 'המקור לא מאפשר נגן מוטמע. יישמר עם כל הפרטים וקישור למקור.' }));
    const aiBtn = h('button', { class: 'btn ai-btn', type: 'button' }, '✨ השלם עם AI');
    const form = h('form', { class: 'edit' },
      ...notes, aiBtn,
      h('label', {}, 'כותרת', h('input', { name: 'title', value: p.title || '', maxlength: 300 })),
      h('label', {}, 'קטגוריה', h('input', { name: 'category', list: 'catList', maxlength: 60, placeholder: 'למשל: מוזיקה', value: store.get('lastCat', '') })),
      h('label', {}, 'שחקנים', h('input', { name: 'actors', list: 'actorList', placeholder: 'מופרדים בפסיק' })),
      h('label', {}, 'חברת הפקה', h('input', { name: 'studio', list: 'studioList', maxlength: 80 })),
      h('label', {}, 'תגיות', h('input', { name: 'tags', placeholder: 'מופרדות בפסיק' })),
      h('label', {}, 'הערות', h('textarea', { name: 'notes', rows: 2 })),
      h('div', { class: 'edit-actions' },
        h('button', { class: 'btn primary', type: 'submit', disabled: !!dup }, 'שמור בספרייה'),
        h('button', { class: 'btn', type: 'button', onclick: closePreview }, 'ביטול')));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(form); const btn = form.querySelector('[type=submit]'); btn.disabled = true;
      try {
        const body = { url: p.url, title: fd.get('title'), category: fd.get('category'), actors: fd.get('actors'), studio: fd.get('studio'), tags: fd.get('tags'), notes: fd.get('notes') };
        await api('/api/links', { method: 'POST', body });
        store.set('lastCat', String(fd.get('category') || ''));
        toast('נשמר ✓');
        closePreview(); $('#addUrl').value = '';
        await reload();
      } catch (err) { toast(err.message, true); btn.disabled = false; }
    });
    aiBtn.addEventListener('click', () => runAI(aiBtn, form, { url: p.url }, p.title));
    pv.replaceChildren(t, form);
  }
  function closePreview() { pvSeq++; pv.hidden = true; pv.replaceChildren(); state.preview = null; }

  // ================= DETAIL / PLAYER =================
  function buildPlayer(l) {
    const e = l.embed || {};
    if (e.type === 'iframe' && e.src) {
      let cls = 'r169'; const style = {};
      if (e.ratio === 'tall') cls = 'tall';
      else if (e.ratio === '9/16') cls = 'r916';
      else if (e.ratio && /^\d+\/\d+$/.test(e.ratio)) { const [a, b] = e.ratio.split('/').map(Number); if (b > a) cls = 'r916'; else style.aspectRatio = `${a}/${b}`; }
      const f = h('iframe', { src: e.src, class: cls, style, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write',
        referrerpolicy: 'strict-origin-when-cross-origin', loading: 'eager', title: l.title || 'נגן' });
      if (e.sandbox) f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
      return f;
    }
    if (e.type === 'video' && e.src) {
      let cls = 'r169'; const style = {};
      if (e.ratio && /^\d+\/\d+$/.test(e.ratio)) { const [a, b] = e.ratio.split('/').map(Number); if (b > a) cls = 'r916'; else style.aspectRatio = `${a}/${b}`; }
      const v = h('video', { src: e.src, controls: true, playsinline: true, autoplay: true, class: cls, style, preload: 'metadata', poster: l.thumbnail || null });
      trackProgress(v, l);
      v.addEventListener('error', async () => { // file link expired/blocked: get a fresh one once, else the platform's own player
        const cur = state.links.find(x => x.id === l.id);
        if (cur && !cur._retried) {
          cur._retried = true;
          try {
            const { link } = await api(`/api/links/${l.id}/refresh`, { method: 'POST', body: {} });
            Object.assign(cur, link);
            if (link.embed?.type === 'video' && link.embed.src !== e.src) { v.replaceWith(buildPlayer(cur)); return; }
          } catch { /* fall through */ }
        }
        const fb = e.fallback || (l.source === 'x' && (String(l.url).match(/status(?:es)?\/(\d+)/) || [])[1] && `https://platform.twitter.com/embed/Tweet.html?id=${String(l.url).match(/status(?:es)?\/(\d+)/)[1]}&theme=dark&dnt=true&lang=he`);
        if (fb) v.replaceWith(buildPlayer({ ...l, embed: { type: 'iframe', src: fb, ratio: 'tall' } }));
      }, { once: true });
      return v;
    }
    const wrap = h('div', { class: 'noembed' });
    if (l.thumbnail) { const im = h('img', { src: l.thumbnail, alt: '', referrerpolicy: 'no-referrer', draggable: 'false' }); wrap.append(im); wrap.addEventListener('click', () => wrap.classList.toggle('reveal')); }
    else wrap.append(h('div', { class: 'ph-big', text: src(l.source).label }));
    wrap.append(h('div', { class: 'msg', text: 'המקור הזה לא מאפשר צפייה בתוך המערכת. לחץ "פתח במקור".' }));
    return wrap;
  }

  // ---------- resume where you left off (native video files) ----------
  function trackProgress(v, l) {
    let last = 0;
    const save = t => { const cur = state.links.find(x => x.id === l.id); if (cur) { cur.progress = t; cur.lastViewed = Date.now(); }
      api(`/api/links/${l.id}/progress`, { method: 'POST', body: { t }, keepalive: true }).catch(() => {}); };
    v.addEventListener('loadedmetadata', () => {
      const p = (state.links.find(x => x.id === l.id) || l).progress || 0;
      if (p > 5 && v.duration && p < v.duration - 10) { v.currentTime = p; toast('ממשיך מ-' + fmtDur(p)); }
    }, { once: true });
    v.addEventListener('timeupdate', () => { if (v.currentTime > 5 && Math.abs(v.currentTime - last) >= 10) { last = v.currentTime; save(Math.floor(v.currentTime)); } });
    v.addEventListener('pause', () => { if (v.currentTime > 5 && !v.ended) save(Math.floor(v.currentTime)); });
    v.addEventListener('ended', () => save(0));
  }

  function openDetail(id, fromEl) {
    const l = state.links.find(x => x.id === id);
    if (!l) return;
    state.current = l;
    closePreview();
    fillDetail(l, true);
    const d = $('#detail');
    ambilight(l);
    if (!d.open) { d.showModal(); if (fromEl) morphFrom(fromEl, $('#player')); }
  }
  // the card's thumbnail flies into the player position (FLIP), then hands over to the real player
  function morphFrom(fromEl, toEl) {
    if (!motionOK()) return;
    const img = fromEl.querySelector('img'); if (!img || !img.complete || document.body.classList.contains('blur')) return;
    const a = fromEl.getBoundingClientRect(), b = toEl.getBoundingClientRect();
    if (!a.width || !b.width) return;
    const m = h('img', { class: 'morph', src: img.src, alt: '' });
    Object.assign(m.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' });
    document.body.append(m);
    const sx = a.width / b.width, sy = a.height / b.height, dx = a.left - b.left, dy = a.top - b.top;
    m.animate([{ transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})`, borderRadius: '14px', opacity: 1 },
      { transform: 'none', borderRadius: '0px', opacity: 1, offset: .8 }, { transform: 'none', opacity: 0 }],
      { duration: 520, easing: 'cubic-bezier(.16,1,.3,1)' }).finished.then(() => m.remove(), () => m.remove());
    $('#detail .sheet-inner').animate([{ opacity: .2 }, { opacity: 1 }], { duration: 420, easing: 'ease-out' });
  }
  // average colour of the thumbnail tints the glow behind the player (only our own cached thumbs: no CORS taint)
  function ambilight(l) {
    const d = $('#detail'); d.style.removeProperty('--amb');
    if (!l.thumbnail || !l.thumbnail.startsWith('/thumbs/')) return;
    const im = new Image();
    im.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = c.height = 12;
        const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, 12, 12);
        const px = x.getImageData(0, 0, 12, 12).data; let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < px.length; i += 4) { const w = Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) + 8; r += px[i] * w; g += px[i + 1] * w; b += px[i + 2] * w; n += w; }
        if (state.current?.id === l.id && n) d.style.setProperty('--amb', `${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)}`);
      } catch { /* ignore */ }
    };
    im.src = l.thumbnail;
  }

  function fillDetail(l, withPlayer) {
    const s = src(l.source);
    if (withPlayer) $('#player').replaceChildren(buildPlayer(l));
    $('#detailMeta').replaceChildren(...[
      h('span', { class: 'badge', style: { position: 'static' } }, h('span', { class: 'dot', style: { '--c': s.c } }), s.label),
      l.author ? h('span', { text: l.author }) : null,
      l.siteName && l.siteName !== s.label ? h('span', { text: l.siteName }) : null,
      h('span', { text: fmtDate(l.createdAt) }),
      l.duration ? h('span', { text: fmtDur(l.duration) }) : null].filter(Boolean));
    $('#detailTitle').textContent = l.title || l.url;
    $('#detailDesc').textContent = l.description && l.description !== l.title ? l.description : '';
    $('#openSrc').href = l.url;
    const dl = $('#dDownload'); dl.hidden = !(l.embed?.type === 'video');
    if (!dl.hidden) { dl.href = `/api/links/${l.id}/download`; dl.setAttribute('download', ''); }
    const inCols = (l.collections || []).length;
    $('#dCol').textContent = inCols ? `📁 באוסף (${inCols})` : '📁 לאוסף'; $('#dCol').classList.toggle('on', !!inCols);
    $('#dFav').classList.toggle('on', l.favorite); $('#dFav').textContent = l.favorite ? '★ במועדפים' : '☆ מועדף';
    $('#dWatched').classList.toggle('on', l.watched); $('#dWatched').textContent = l.watched ? '✓ נצפה' : '◌ סמן כנצפה';
    const f = $('#editForm');
    if (withPlayer || f.dataset.lid !== String(l.id) || f.dataset.saved === '1') {   // don't wipe unsaved edits (or AI suggestions) on ★ / ✓
      f.dataset.lid = String(l.id); f.dataset.saved = '';
      f.querySelectorAll('.ai-status').forEach(x => x.remove()); f.querySelectorAll('.ai-filled').forEach(x => x.classList.remove('ai-filled'));
      const el = f.elements; el.title.value = l.title || ''; el.category.value = l.category || ''; el.tags.value = (l.tags || []).join(', '); el.notes.value = l.notes || '';
      el.actors.value = (l.actors || []).join(', '); el.studio.value = l.studio || '';
    }
    const goFilter = (k, v) => { $('#detail').close(); setF(k, v); window.scrollTo({ top: 0, behavior: 'smooth' }); };
    $('#detailPeople').replaceChildren(...[
      ...(l.actors || []).map(a => h('button', { type: 'button', class: 'pchip', onclick: () => goFilter('actor', a), title: 'כל הסרטונים של ' + a }, '🎭 ' + a)),
      l.studio ? h('button', { type: 'button', class: 'pchip studio', onclick: () => goFilter('studio', l.studio), title: 'כל הסרטונים של ' + l.studio }, '🎬 ' + l.studio) : null,
    ].filter(Boolean));
  }

  $('#detail').addEventListener('close', () => { $('#player').replaceChildren(); state.current = null; });

  async function patch(body, msg) {
    const l = state.current; if (!l) return;
    try {
      const { link } = await api(`/api/links/${l.id}`, { method: 'PATCH', body });
      Object.assign(l, link); const g = state.links.find(x => x.id === l.id); if (g && g !== l) Object.assign(g, link); state.current = l;
      fillDetail(l, false); render();
      if (msg) toast(msg);
      api('/api/meta').then(m => { state.meta = m; renderFilters(); }).catch(() => {});
    } catch (e) { toast(e.message, true); }
  }
  $('#dFav').addEventListener('click', e => { const on = !state.current.favorite; if (on) sparks(e.currentTarget); patch({ favorite: on }); });
  $('#dWatched').addEventListener('click', () => patch({ watched: !state.current.watched }));
  $('#editForm').addEventListener('submit', e => {
    e.preventDefault(); const el = e.currentTarget.elements; e.currentTarget.dataset.saved = '1';
    patch({ title: el.title.value, category: el.category.value, actors: el.actors.value, studio: el.studio.value, tags: el.tags.value, notes: el.notes.value }, 'נשמר ✓');
  });
  $('#dRefresh').addEventListener('click', async e => {
    const btn = e.currentTarget; const l = state.current; btn.disabled = true; btn.textContent = 'מרענן…';
    try {
      const { link } = await api(`/api/links/${l.id}/refresh`, { method: 'POST', body: {} });
      Object.assign(l, link); fillDetail(l, true); render(); toast('הפרטים עודכנו');
    } catch (err) { toast(err.message, true); }
    finally { btn.disabled = false; btn.textContent = '⟳ רענן פרטים'; }
  });
  $('#dDelete').addEventListener('click', async () => {
    const l = state.current;
    if (!confirm(`למחוק את "${l.title || l.url}"?\nאי אפשר לבטל.`)) return;
    try { await api(`/api/links/${l.id}`, { method: 'DELETE' }); $('#detail').close(); toast('נמחק'); await reload(); }
    catch (e) { toast(e.message, true); }
  });


  // ================= VERTICAL FEED (one video per screen, swipe up/down) =================
  const feed = { list: [], io: null, active: -1, muted: store.get('feedMuted', false) };
  function openFeed(startId) { feedFrom(filtered(), startId); } // exactly the list the user is filtering right now
  function feedFrom(list, startId) {
    if (!list.length) return;
    feed.list = list;
    const start = Math.max(0, list.findIndex(x => x.id === startId));
    $('#detail').open && $('#detail').close();
    const scroll = $('#feedScroll');
    scroll.replaceChildren(...list.map((l, i) => slideEl(l, i)));
    $('#feed').hidden = false; document.body.style.overflow = 'hidden';
    if (!store.get('feedHint', false)) {
      store.set('feedHint', true);
      const hint = h('div', { class: 'feed-hint' }, h('b', { text: 'איך משתמשים בפיד' }),
        h('span', { text: '⇅ מחליקים למעלה/למטה' }), h('span', { text: '★ הקשה כפולה = מועדף' }), h('span', { text: '⇆ החלקה הצידה = נצפה והבא' }),
        h('span', { text: '⏩ החזקה = מהירות ×2' }), h('span', { text: '⏯ הקשה = עצירה/המשך' }), h('small', { text: 'הקש כדי להתחיל' }));
      hint.addEventListener('click', () => hint.remove()); $('#feed').append(hint); setTimeout(() => hint.remove(), 7000);
    }
    feed.io?.disconnect();
    feed.io = new IntersectionObserver(entries => {
      for (const en of entries) if (en.isIntersecting && en.intersectionRatio > 0.6) activate(Number(en.target.dataset.i));
    }, { root: scroll, threshold: [0.6] });
    scroll.querySelectorAll('.slide').forEach(sl => feed.io.observe(sl));
    scroll.scrollTop = start * scroll.clientHeight;
    requestAnimationFrame(() => { scroll.scrollTop = start * scroll.clientHeight; activate(start); });
  }
  function closeFeed() {
    feed.io?.disconnect(); feed.io = null; feed.active = -1;
    $('#feedScroll').replaceChildren(); $('#feed').hidden = true; document.body.style.overflow = '';
    render();
  }
  function slideEl(l, i) {
    const sl = h('section', { class: 'slide', 'data-i': i, 'aria-label': l.title || '' });
    if (l.thumbnail) sl.append(h('div', { class: 'bg', style: { backgroundImage: `url("${String(l.thumbnail).replace(/"/g, '%22')}")` } }));
    const stage = h('div', { class: 'stage' }); sl.append(stage); posterInto(stage, l);
    sl.append(h('div', { class: 'slide-ui' },
      h('h3', { text: l.title || l.url }),
      h('div', { class: 'sub' }, h('span', { class: 'badge', style: { position: 'static' } }, h('span', { class: 'dot', style: { '--c': src(l.source).c } }), src(l.source).label),
        [l.actors?.slice(0, 3).join(', '), l.studio, l.author].filter(Boolean)[0] ? h('span', { text: [l.actors?.slice(0, 3).join(', '), l.studio].filter(Boolean).join(' · ') || l.author }) : null,
        l.category ? h('span', { class: 'cat', text: l.category }) : null)));
    sl.append(slideActs(l));
    feedGestures(sl, l);
    return sl;
  }
  // double-tap = ★ · swipe sideways = watched + next · hold = 2× speed · tap = play/pause (native video)
  function feedGestures(sl, l) {
    let x0 = 0, y0 = 0, t0 = 0, lastTap = 0, holdT = null, held = false, tapT = null;
    const vid = () => sl.querySelector('.stage video');
    sl.addEventListener('pointerdown', e => {
      if (e.target.closest('.slide-acts, .unmute, a, button')) return;
      x0 = e.clientX; y0 = e.clientY; t0 = Date.now(); held = false;
      holdT = setTimeout(() => { const v = vid(); if (v) { held = true; v.playbackRate = 2; sl.classList.add('fast'); try { navigator.vibrate?.(10); } catch { /* */ } } }, 450);
    });
    const endHold = () => { clearTimeout(holdT); if (held) { const v = vid(); if (v) v.playbackRate = 1; sl.classList.remove('fast'); } };
    sl.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 12) clearTimeout(holdT); });
    sl.addEventListener('pointercancel', endHold);
    sl.addEventListener('pointerup', e => {
      if (e.target.closest('.slide-acts, .unmute, a, button')) return;
      const dx = e.clientX - x0, dy = e.clientY - y0; endHold();
      if (held) { held = false; return; }
      if (Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy)) {             // sideways swipe
        clearTimeout(tapT);
        if (!l.watched) feedPatch(l, { watched: true });
        sl.classList.add(dx > 0 ? 'out-r' : 'out-l'); toast('✓ סומן כנצפה');
        setTimeout(() => { sl.classList.remove('out-r', 'out-l'); const sc = $('#feedScroll'); sc.scrollBy({ top: sc.clientHeight, behavior: 'smooth' }); }, 220);
        return;
      }
      if (Math.hypot(dx, dy) > 12 || Date.now() - t0 > 400) return;
      const now = Date.now();
      if (now - lastTap < 300) {                                                  // double tap
        clearTimeout(tapT); lastTap = 0;
        heartBurst(sl, e.clientX, e.clientY);
        if (!l.favorite) feedPatch(l, { favorite: true });
        return;
      }
      lastTap = now;
      tapT = setTimeout(() => { const v = vid(); if (v) { v.paused ? v.play().catch(() => {}) : v.pause(); sl.classList.toggle('paused', v.paused); } }, 300);
    });
    sl.addEventListener('dblclick', e => e.preventDefault());
  }
  function heartBurst(sl, x, y) {
    const r = sl.getBoundingClientRect();
    const hb = h('span', { class: 'burst', text: '★', style: { left: (x - r.left) + 'px', top: (y - r.top) + 'px' } });
    sl.append(hb); setTimeout(() => hb.remove(), 800);
    try { navigator.vibrate?.(20); } catch { /* */ }
  }
  function posterInto(stage, l) {
    stage.replaceChildren(l.thumbnail ? h('img', { class: 'poster', src: l.thumbnail, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' }) : h('div', { class: 'ph-big', text: src(l.source).label }));
  }
  function slideActs(l) {
    const b = (txt, sub, on, fn, title) => { const x = h('button', { type: 'button', class: on ? 'on' : null, title, 'aria-label': title }, txt, h('small', { text: sub })); x.addEventListener('click', fn); return x; };
    return h('div', { class: 'slide-acts' },
      b('★', 'מועדף', l.favorite, e => { if (!l.favorite) sparks(e.currentTarget); feedPatch(l, { favorite: !l.favorite }); }, 'מועדף'),
      b('✓', 'נצפה', l.watched, () => feedPatch(l, { watched: !l.watched }), 'נצפה'),
      b('ⓘ', 'פרטים', false, () => { pauseActive(); openDetail(l.id); }, 'פרטים'),
      l.embed?.type === 'video' ? b(feed.muted ? '🔇' : '🔊', 'סאונד', false, e => {
        const v = $(`#feedScroll .slide[data-i="${feed.list.indexOf(l)}"] .stage video`); feed.muted = !feed.muted; store.set('feedMuted', feed.muted);
        if (v) { v.muted = feed.muted; if (!v.muted) v.play().catch(() => {}); }
        e.currentTarget.firstChild.textContent = feed.muted ? '🔇' : '🔊';
        $(`#feedScroll .slide[data-i="${feed.list.indexOf(l)}"] .unmute`)?.remove();
      }, 'סאונד') : null,
      h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', title: 'פתיחה באתר', 'aria-label': 'פתיחה באתר' }, '↗', h('small', { text: 'באתר' })));
  }
  async function feedPatch(l, body) {
    try {
      const { link } = await api(`/api/links/${l.id}`, { method: 'PATCH', body });
      Object.assign(l, link);
      const sl = $(`#feedScroll .slide[data-i="${feed.list.indexOf(l)}"]`);
      sl?.querySelector('.slide-acts').replaceWith(slideActs(l));
    } catch (e) { toast(e.message, true); }
  }
  function pauseActive() { $('#feedScroll .slide video')?.pause(); }
  function activate(i) {
    if (i === feed.active || !feed.list[i]) return;
    const scroll = $('#feedScroll');
    if (feed.active >= 0) { const old = scroll.querySelector(`.slide[data-i="${feed.active}"] .stage`); if (old) posterInto(old, feed.list[feed.active]); }
    feed.active = i;
    $('#feedCount').textContent = `${i + 1} / ${feed.list.length}`;
    const l = feed.list[i]; const stage = scroll.querySelector(`.slide[data-i="${i}"] .stage`);
    const player = buildPlayer(l);
    stage.replaceChildren(player);
    const v = player.tagName === 'VIDEO' ? player : null;
    if (v) {
      v.controls = false;                                        // feed is tap-to-pause, like short-video apps
      const bar = h('span', { class: 'fbar' }, h('i'));
      stage.append(bar);
      v.addEventListener('timeupdate', () => { if (v.duration) bar.firstChild.style.width = (v.currentTime / v.duration * 100) + '%'; });
      v.loop = true; v.muted = feed.muted;
      v.play().catch(() => { // browsers block sound without a tap: start muted, offer unmute
        v.muted = true; v.play().catch(() => {});
        const um = h('button', { class: 'unmute', type: 'button' }, '🔇 הקש לסאונד');
        um.addEventListener('click', () => { v.muted = false; feed.muted = false; store.set('feedMuted', false); v.play(); um.remove(); });
        stage.append(um);
      });
      v.addEventListener('volumechange', () => { feed.muted = v.muted; store.set('feedMuted', v.muted); });
    }
  }
  $('#feedClose').addEventListener('click', closeFeed);
  addEventListener('keydown', e => {
    if ($('#feed').hidden || $('#detail').open) return;
    const sc = $('#feedScroll');
    const cur = feed.list[feed.active];
    if (e.key === 'Escape') closeFeed();
    else if ((e.key === 'f' || e.key === 'כ') && cur) { feedPatch(cur, { favorite: !cur.favorite }); toast(cur.favorite ? 'הוסר ממועדפים' : '★ נוסף למועדפים'); }
    else if ((e.key === 'w' || e.key === "'") && cur) { feedPatch(cur, { watched: true }); sc.scrollBy({ top: sc.clientHeight, behavior: 'smooth' }); }
    else if (e.key === ' ') { const v = sc.querySelector(`.slide[data-i="${feed.active}"] video`); if (v) { e.preventDefault(); v.paused ? v.play() : v.pause(); } }
    else if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); sc.scrollBy({ top: sc.clientHeight, behavior: 'smooth' }); }
    else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); sc.scrollBy({ top: -sc.clientHeight, behavior: 'smooth' }); }
  });
  $('#dFeed').addEventListener('click', () => openFeed(state.current.id));

  // ================= SETTINGS =================
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.currentTarget;
    try { await api('/api/password', { method: 'POST', body: { current: f.elements.current.value, next: f.elements.next.value } }); f.reset(); toast('הסיסמה עודכנה'); }
    catch (err) { toast(err.message, true); }
  });
  async function renderQuickSettings() {
    try {
      const [st, { passkeys }] = await Promise.all([api('/api/state'), api('/api/webauthn/list')]);
      state.methods = { pattern: st.pattern, passkey: st.passkey };
      $('#btnSetPattern').textContent = st.pattern ? 'שנה תבנית' : 'הגדר תבנית';
      $('#btnDelPattern').hidden = !st.pattern;
      $('#btnAddFace').hidden = !canPasskey();
      $('#btnAddFace').textContent = `הפעל ${faceLabel()} במכשיר הזה`;
      $('#faceList').replaceChildren(...passkeys.map(k => h('li', {},
        h('span', { text: '🔐 ' + (k.name || 'מכשיר') }),
        h('small', { text: k.lastUsed ? 'שימוש אחרון ' + fmtDate(k.lastUsed) : 'נוסף ' + fmtDate(k.createdAt) }),
        h('button', { type: 'button', onclick: async () => { if (!confirm(`להסיר את ${k.name}?`)) return; await api(`/api/webauthn/${k.id}`, { method: 'DELETE' }); renderQuickSettings(); } }, 'הסר'))));
    } catch (e) { toast(e.message, true); }
  }
  $('#btnSettings').addEventListener('click', renderQuickSettings);


  // ================= AI =================
  let aiProviders = null;
  async function renderAI() {
    const box = $('#aiBox');
    try {
      if (!aiProviders) aiProviders = (await api('/api/ai/providers')).providers;
      const { keys } = await api('/api/ai/keys');
      const items = keys.map((k, i) => {
        const st = k.coolingUntil ? h('span', { class: 'st cool', text: '⏳ בהמתנה (מכסה/תקלה) עד ' + new Date(k.coolingUntil).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) })
          : k.lastError ? h('span', { class: 'st err', text: '⚠ ' + k.lastError })
          : k.lastOkAt ? h('span', { class: 'st ok', text: '✓ עבד לאחרונה ' + fmtDate(k.lastOkAt) }) : h('span', { class: 'st', text: 'עוד לא נוסה' });
        const act = (label, fn, cls) => h('button', { type: 'button', class: cls || null, onclick: async () => { try { await fn(); } catch (e) { toast(e.message, true); } renderAI(); } }, label);
        return h('li', {},
          h('div', { class: 'ktop' }, h('b', { text: `${i + 1}. ${k.providerLabel}${k.label ? ' — ' + k.label : ''}` }), h('span', { class: 'mono', text: '••••' + k.last4 })),
          h('span', { class: 'mono', text: 'model: ' + (k.model || k.defaultModel || '—') }),
          st,
          h('div', { class: 'acts' },
            i > 0 ? act('↑', () => api(`/api/ai/keys/${k.id}`, { method: 'PATCH', body: { move: 'up' } })) : null,
            i < keys.length - 1 ? act('↓', () => api(`/api/ai/keys/${k.id}`, { method: 'PATCH', body: { move: 'down' } })) : null,
            act('בדוק', async () => { const r = await api(`/api/ai/keys/${k.id}/test`, { method: 'POST', body: {} }); toast(r.ok ? `✓ ${k.providerLabel} עונה` : 'ענה, אבל לא כמצופה: ' + r.sample, !r.ok); }),
            act(k.enabled ? 'כבה' : 'הפעל', () => api(`/api/ai/keys/${k.id}`, { method: 'PATCH', body: { enabled: !k.enabled } })),
            act('שנה מודל', async () => { const m = prompt('שם המודל (ריק = ברירת מחדל):', k.model || ''); if (m !== null) await api(`/api/ai/keys/${k.id}`, { method: 'PATCH', body: { model: m } }); }),
            act('מחק', async () => { if (confirm('למחוק את המפתח?')) await api(`/api/ai/keys/${k.id}`, { method: 'DELETE' }); }, 'del')));
      });
      const sel = h('select', { 'aria-label': 'ספק' }, ...aiProviders.map(pv => h('option', { value: pv.id }, pv.label)));
      const key = h('input', { type: 'password', placeholder: 'מפתח API', autocomplete: 'off', dir: 'ltr' });
      const model = h('input', { placeholder: 'מודל (לא חובה)', dir: 'ltr' });
      const baseUrl = h('input', { placeholder: 'https://… (לספק מותאם בלבד)', dir: 'ltr', hidden: true });
      const label = h('input', { placeholder: 'כינוי (לא חובה), למשל: חשבון עבודה', maxlength: 40 });
      const syncSel = () => { const pv = aiProviders.find(x => x.id === sel.value); model.placeholder = pv.defaultModel ? `מודל (ברירת מחדל: ${pv.defaultModel})` : 'מודל (חובה)'; baseUrl.hidden = !pv.needsBase; };
      sel.addEventListener('change', syncSel); syncSel();
      const add = h('button', { class: 'btn primary', type: 'button' }, 'הוסף מפתח');
      add.addEventListener('click', async () => {
        add.disabled = true;
        try { await api('/api/ai/keys', { method: 'POST', body: { provider: sel.value, apiKey: key.value, model: model.value, baseUrl: baseUrl.value, label: label.value } }); key.value = ''; toast('המפתח נשמר בשרת ✓'); renderAI(); }
        catch (e) { toast(e.message, true); add.disabled = false; }
      });
      box.replaceChildren(
        h('p', { text: 'אפשר להוסיף כמה מפתחות. הם נוסים לפי הסדר — אם ספק נופל או שנגמרה המכסה, הבא בתור עונה. המפתח נשמר בשרת בלבד; כאן רואים רק 4 תווים אחרונים.' }),
        keys.length ? h('ul', { class: 'ai-keys' }, ...items) : h('p', { text: 'עוד אין מפתחות.' }),
        h('div', { class: 'ai-add' }, sel, key, model, baseUrl, label, add));
    } catch (e) { box.replaceChildren(h('p', { class: 'err', text: e.message })); }
  }
  $('#btnSettings').addEventListener('click', renderAI);

  // fill a form from an AI suggestion: empty fields get filled, lists are merged, the title is replaced only if the user didn't edit it
  const FIELD_HE = { title: 'כותרת', category: 'קטגוריה', studio: 'חברת הפקה', actors: 'שחקנים', tags: 'תגיות', notes: 'הערות' };
  function applySuggestion(form, sug, autoTitle) {
    const el = form.elements; const changed = []; const before = {};
    form.querySelectorAll('.ai-filled').forEach(x => x.classList.remove('ai-filled'));
    const set = (name, val) => { if (!el[name] || !val) return; before[name] = el[name].value; el[name].value = val; el[name].classList.add('ai-filled'); changed.push(name);
      el[name].addEventListener('input', () => el[name].classList.remove('ai-filled'), { once: true }); };
    if (sug.title && (!el.title.value.trim() || el.title.value.trim() === (autoTitle || '').trim()) && sug.title !== el.title.value) set('title', sug.title);
    if (sug.category && !el.category.value.trim()) set('category', sug.category);
    if (sug.studio && !el.studio.value.trim()) set('studio', sug.studio);
    const merge = (name, arr) => { if (!arr?.length) return; const cur = el[name].value.split(/[,،]/).map(x => x.trim()).filter(Boolean); const next = [...new Set([...cur, ...arr])]; if (next.length > cur.length) set(name, next.join(', ')); };
    merge('actors', sug.actors); merge('tags', sug.tags);
    if (sug.notes && !el.notes.value.trim()) set('notes', sug.notes);
    return { changed, before };
  }
  // one status panel right under the ✨ button: working → done (which fields) / nothing new / error with a way forward
  function aiPanel(btn) {
    let p = btn.nextElementSibling;
    if (!p || !p.classList.contains('ai-status')) { p = h('div', { class: 'ai-status', role: 'status', 'aria-live': 'polite' }); btn.after(p); }
    return p;
  }
  async function runAI(btn, form, target, autoTitle) {
    const el = form.elements; const label = btn.dataset.label || (btn.dataset.label = btn.textContent);
    const panel = aiPanel(btn); const t0 = Date.now();
    btn.disabled = true; btn.classList.add('busy'); btn.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }), ' ה-AI עובד…');
    const secs = h('b', { text: '0' });
    panel.className = 'ai-status working';
    panel.replaceChildren(h('div', { class: 'ai-bar' }, h('i')),
      h('p', {}, '✨ קורא את הקישור ומשלים פרטים… ', secs, ' שנ׳'),
      h('small', { text: 'אם ספק אחד לא עונה, עוברים אוטומטית לבא בתור.' }));
    const tick = setInterval(() => { secs.textContent = String(Math.round((Date.now() - t0) / 1000)); }, 500);
    const done = () => { clearInterval(tick); btn.disabled = false; btn.classList.remove('busy'); btn.textContent = label; };
    try {
      const current = { title: el.title.value, category: el.category.value, actors: el.actors.value, studio: el.studio.value, tags: el.tags.value, notes: el.notes.value };
      const r = await api('/api/ai/complete', { method: 'POST', body: { ...target, current } });
      done();
      const { changed, before } = applySuggestion(form, r.suggestion, autoTitle);
      const dropped = (r.suggestion.dropped?.actors || 0) + (r.suggestion.dropped?.studio || 0);
      const took = ((Date.now() - t0) / 1000).toFixed(1);
      const dropNote = dropped ? h('small', { text: `${dropped} שמות לא נכנסו — הם לא מופיעים במקור, ולא ממציאים.` }) : null;
      if (changed.length) {
        panel.className = 'ai-status ok';
        panel.replaceChildren(
          h('p', {}, h('b', { text: `✓ הושלמו ${changed.length} שדות` }), ` · ${r.used.label} · ${took} שנ׳`),
          h('div', { class: 'ai-chips' }, ...changed.map(n => h('button', { type: 'button', class: 'chip on', onclick: () => { el[n].focus(); el[n].scrollIntoView({ block: 'center', behavior: 'smooth' }); } }, FIELD_HE[n] || n))),
          dropNote,
          h('div', { class: 'row-btns' },
            h('small', { class: 'warn', text: 'עוד לא נשמר — בדוק ולחץ "שמור".' }),
            h('button', { type: 'button', class: 'btn', onclick: () => {
              for (const [n, v] of Object.entries(before)) { el[n].value = v; el[n].classList.remove('ai-filled'); }
              panel.className = 'ai-status'; panel.replaceChildren(h('p', { text: '↩ השינויים של ה-AI בוטלו.' }));
            } }, '↩ בטל')));
        toast(`✨ הושלמו ${changed.length} שדות — בדוק ושמור`);
        try { navigator.vibrate?.([10, 40, 10]); } catch { /* */ }
      } else {
        panel.className = 'ai-status none';
        panel.replaceChildren(h('p', {}, h('b', { text: 'ה-AI לא מצא פרטים חדשים' }), ` · ${r.used.label} · ${took} שנ׳`),
          h('small', { text: 'השדות כבר מלאים, או שבמקור אין מספיק מידע. אפשר למלא ידנית.' }), dropNote);
        toast('ה-AI לא מצא פרטים חדשים');
      }
    } catch (e) {
      done();
      const noKey = /לא הוגדר אף מפתח|המפתח לא נמצא/.test(e.message);
      const limited = /429|quota|rate|מכסה|credit/i.test(e.message);
      panel.className = 'ai-status err';
      panel.replaceChildren(
        h('p', {}, h('b', { text: noKey ? '✕ אין מפתח AI' : limited ? '✕ נגמרה המכסה אצל הספק' : '✕ ההשלמה נכשלה' })),
        h('small', { text: noKey ? 'כדי שה-AI יעבוד צריך להוסיף מפתח אחד לפחות.' : limited ? 'נסה שוב בעוד כמה דקות, או הוסף ספק נוסף כגיבוי.' : e.message }),
        h('div', { class: 'row-btns' },
          noKey ? h('button', { type: 'button', class: 'btn primary', onclick: () => { document.querySelectorAll('dialog[open]').forEach(d => d.close()); $('#btnSettings').click(); setTimeout(() => $('#aiBox')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 250); } }, 'הוסף מפתח AI')
            : h('button', { type: 'button', class: 'btn', onclick: () => runAI(btn, form, target, autoTitle) }, '⟳ נסה שוב')));
      toast(noKey ? 'אין מפתח AI — הוסף בהגדרות' : 'ההשלמה נכשלה', true);
    }
  }
  $('#dAI').addEventListener('click', e => runAI(e.currentTarget, $('#editForm'), { id: state.current.id }, state.current.title));

  // ---------- Telegram bot settings ----------
  async function renderTelegram() {
    const box = $('#tgBox');
    let info;
    try { info = await api('/api/telegram'); } catch (e) { box.replaceChildren(h('p', { class: 'err', text: e.message })); return; }
    const err = info.lastError ? h('p', { class: 'err', text: 'שגיאה אחרונה: ' + info.lastError }) : null;
    if (!info.configured) {
      const inp = h('input', { type: 'password', placeholder: '1234567890:AAE...', autocomplete: 'off', dir: 'ltr', 'aria-label': 'טוקן הבוט' });
      const btn = h('button', { class: 'btn primary', type: 'button' }, 'חבר בוט');
      btn.addEventListener('click', async () => {
        btn.disabled = true; btn.textContent = 'בודק…';
        try { await api('/api/telegram', { method: 'POST', body: { token: inp.value } }); inp.value = ''; toast('הבוט מחובר ✓'); renderTelegram(); }
        catch (e) { toast(e.message, true); btn.disabled = false; btn.textContent = 'חבר בוט'; }
      });
      box.replaceChildren(
        h('ol', {},
          h('li', {}, 'בטלגרם פתח את ', h('a', { href: 'https://t.me/BotFather', target: '_blank', rel: 'noopener noreferrer' }, '@BotFather'), ' ושלח ', h('code', { text: '/newbot' })),
          h('li', { text: 'בחר שם לבוט ושם משתמש שמסתיים ב-bot' }),
          h('li', { text: 'העתק את הטוקן שהוא שולח לך והדבק כאן:' })),
        inp, btn, err || '');
      return;
    }
    const tg = `https://t.me/${info.username}`;
    if (!info.linked) {
      box.replaceChildren(
        h('p', { class: 'status' }, '🤖 הבוט ', h('b', { text: '@' + info.username }), ' מוכן. נשאר לחבר אותו אליך:'),
        h('a', { class: 'btn primary', href: `${tg}?start=${info.code}`, target: '_blank', rel: 'noopener noreferrer' }, 'פתח בטלגרם ולחץ Start'),
        h('p', { text: 'או שלח לבוט את ההודעה:' }), h('div', { class: 'bigcode', text: `/start ${info.code}` }),
        h('div', { class: 'row-btns' },
          h('button', { class: 'btn', type: 'button', onclick: renderTelegram }, '⟳ בדוק שוב'),
          h('button', { class: 'btn danger', type: 'button', onclick: removeBot }, 'הסר בוט')),
        err || '');
      return;
    }
    box.replaceChildren(
      h('p', { class: 'status' }, h('span', { class: 'ok', text: '✅ מחובר' }), ' ל-', h('b', { text: '@' + info.username })),
      h('p', { text: 'שלח לבוט קישור (או שתף אליו מכל אפליקציה) והוא יישמר כאן. אפשר להוסיף #תגיות בהודעה.' }),
      h('div', { class: 'row-btns' },
        h('a', { class: 'btn', href: tg, target: '_blank', rel: 'noopener noreferrer' }, 'פתח את הבוט'),
        h('button', { class: 'btn', type: 'button', onclick: async () => { if (!confirm('לנתק את הצ׳אט הנוכחי ולקבל קוד חיבור חדש?')) return; await api('/api/telegram/code', { method: 'POST', body: {} }); renderTelegram(); } }, 'חבר צ׳אט אחר'),
        h('button', { class: 'btn danger', type: 'button', onclick: removeBot }, 'הסר בוט')),
      err || '');
  }
  async function removeBot() {
    if (!confirm('להסיר את הבוט מהאפליקציה? (הבוט עצמו נשאר בטלגרם)')) return;
    await api('/api/telegram', { method: 'DELETE' }); toast('הבוט הוסר'); renderTelegram();
  }
  $('#btnSettings').addEventListener('click', renderTelegram);
  $('#btnAddFace').addEventListener('click', async e => {
    const b = e.currentTarget; b.disabled = true;
    try { await faceRegister(); toast(`${faceLabel()} הופעל ✓`); renderQuickSettings(); }
    catch (err) { toast(webauthnError(err), true); }
    finally { b.disabled = false; }
  });
  let newPattern = null, setupPad = null;
  $('#btnSetPattern').addEventListener('click', () => {
    newPattern = null; $('#patternForm').hidden = true; $('#patStep').textContent = 'צייר תבנית שעוברת לפחות 4 נקודות';
    setupPad = patternPad($('#patternSetupPad'), seq => {
      if (seq.length < 4) { setupPad.flash('bad'); $('#patStep').textContent = 'קצר מדי — לפחות 4 נקודות'; return; }
      if (!newPattern) { newPattern = seq; setupPad.flash('good'); $('#patStep').textContent = 'צייר שוב לאישור'; return; }
      if (newPattern.join() !== seq.join()) { setupPad.flash('bad'); newPattern = null; $('#patStep').textContent = 'לא תואם — מתחילים מחדש'; return; }
      setupPad.flash('good'); $('#patStep').textContent = 'מעולה. הקלד את הסיסמה הנוכחית לאישור'; $('#patternForm').hidden = false;
      $('#patternForm').elements.current.focus();
    });
    $('#patternDlg').showModal();
  });
  $('#patternForm').addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.currentTarget; // currentTarget is null after the first await
    try {
      await api('/api/pattern', { method: 'POST', body: { current: form.elements.current.value, pattern: newPattern } });
      form.reset(); $('#patternDlg').close(); store.set('lockMode', 'pattern'); toast('התבנית נשמרה ✓'); renderQuickSettings();
    } catch (err) { toast(err.message, true); }
  });
  $('#btnDelPattern').addEventListener('click', async () => {
    const current = prompt('להסרת התבנית הקלד את הסיסמה הנוכחית:');
    if (!current) return;
    try { await api('/api/pattern', { method: 'POST', body: { current, pattern: null } }); toast('התבנית הוסרה'); renderQuickSettings(); }
    catch (err) { toast(err.message, true); }
  });
  $('#idleSel').addEventListener('change', e => { store.set('idle', Number(e.target.value)); toast('נשמר'); });
  $('#importFile').addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const r = await api('/api/import', { method: 'POST', body: data });
      toast(`יובאו ${r.added} קישורים, ${r.skipped} דולגו`); await reload();
    } catch (err) { toast('ייבוא נכשל: ' + err.message, true); }
  });

  // ================= TABS =================
  function setTab(t) {
    state.tab = t;
    document.querySelectorAll('#tabs [data-tab], #bnav [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
    for (const [k, id] of [['videos', '#viewVideos'], ['collections', '#viewCollections'], ['tonight', '#viewTonight'], ['lists', '#viewLists']]) {
      const v = $(id); const show = k === t; v.hidden = !show;
      if (show) { v.classList.remove('enter'); void v.offsetWidth; v.classList.add('enter'); }
    }
    renderTab(); window.scrollTo({ top: 0 });
  }
  function renderTab() {
    if (state.tab === 'collections') renderCollections();
    else if (state.tab === 'tonight') renderTonight();
    else if (state.tab === 'lists') renderNames();
  }
  document.querySelectorAll('#tabs [data-tab], #bnav [data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  function goVideos(patchF) { clearFilters(); Object.assign(state.f, patchF); renderFilters(); render(); setTab('videos'); }

  // ================= COLLECTIONS =================
  async function loadCollections() { state.collections = (await api('/api/collections')).collections; }
  function renderCollections() {
    const g = $('#colGrid');
    $('#colEmpty').hidden = !!state.collections.length;
    if (!state.collections.length) $('#colEmpty').replaceChildren(emptyState('📁', 'עוד אין אוספים', 'אוסף הוא רשימה שלך — למשל "לסוף שבוע" או "הכי טובים". סרטון יכול להיות בכמה אוספים.', [['+ צור אוסף ראשון', () => $('#btnNewCol').click(), true]]));
    g.replaceChildren(...state.collections.map(c => {
      const cover = h('span', { class: 'thumb' });
      if (c.cover) { cover.append(h('img', { src: c.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', draggable: 'false' })); revealable(cover); }
      else cover.append(h('span', { class: 'ph', text: '📁' }));
      return h('div', { class: 'col-card' },
        h('button', { type: 'button', class: 'col-open', onclick: () => goVideos({ collection: c.id }) }, cover,
          h('span', { class: 'col-name', text: c.name }), h('span', { class: 'n', text: `${c.count} סרטונים` })),
        h('div', { class: 'col-acts' },
          h('button', { type: 'button', title: 'פיד מהאוסף', onclick: () => { goVideos({ collection: c.id }); const l = filtered()[0]; if (l) openFeed(l.id); } }, '⇅'),
          h('button', { type: 'button', title: 'שינוי שם', onclick: async () => {
            const name = prompt('שם חדש לאוסף:', c.name); if (!name?.trim()) return;
            try { await api(`/api/collections/${c.id}`, { method: 'PATCH', body: { name } }); await loadCollections(); renderCollections(); } catch (e) { toast(e.message, true); } } }, '✎'),
          h('button', { type: 'button', title: 'מחיקת האוסף', onclick: async () => {
            if (!confirm(`למחוק את האוסף "${c.name}"?\nהסרטונים עצמם לא יימחקו.`)) return;
            try { await api(`/api/collections/${c.id}`, { method: 'DELETE' }); await reload(); } catch (e) { toast(e.message, true); } } }, '🗑')));
    }));
  }
  $('#btnNewCol').addEventListener('click', async () => {
    const name = prompt('שם לאוסף החדש:'); if (!name?.trim()) return;
    try { await api('/api/collections', { method: 'POST', body: { name } }); await loadCollections(); renderCollections(); toast('האוסף נוצר'); } catch (e) { toast(e.message, true); }
  });
  function renderColChecks() {
    const l = state.current; if (!l) return;
    $('#colChecks').replaceChildren(...(state.collections.length ? state.collections.map(c => {
      const inp = h('input', { type: 'checkbox', checked: (l.collections || []).includes(c.id) });
      inp.addEventListener('change', async () => {
        try {
          await api(`/api/collections/${c.id}/items`, { method: 'POST', body: { linkId: l.id, add: inp.checked } });
          l.collections = inp.checked ? [...new Set([...(l.collections || []), c.id])] : (l.collections || []).filter(x => x !== c.id);
          await loadCollections(); fillDetail(l, false); toast(inp.checked ? `נוסף ל"${c.name}"` : `הוסר מ"${c.name}"`);
        } catch (e) { inp.checked = !inp.checked; toast(e.message, true); }
      });
      return h('li', {}, h('label', {}, inp, h('span', { text: c.name }), h('small', { text: String(c.count) })));
    }) : [h('li', { class: 'muted', text: 'אין עדיין אוספים — צור אחד למטה' })]));
  }
  $('#dCol').addEventListener('click', () => { renderColChecks(); $('#colDlg').showModal(); });
  $('#colNewForm').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.currentTarget; const name = f.elements.name.value.trim(); const l = state.current;
    if (!name || !l) return;
    try {
      const { collection } = await api('/api/collections', { method: 'POST', body: { name } });
      await api(`/api/collections/${collection.id}/items`, { method: 'POST', body: { linkId: l.id } });
      l.collections = [...(l.collections || []), collection.id]; f.reset();
      await loadCollections(); renderColChecks(); fillDetail(l, false); toast(`נוסף ל"${name}"`);
    } catch (err) { toast(err.message, true); }
  });

  // ================= TONIGHT (pick by mood) =================
  const DAY = 86400000;
  const MOODS = [
    { k: 'short', label: '⚡ משהו קצר', hint: 'עד 5 דקות', f: l => l.duration && l.duration <= 300 },
    { k: 'long', label: '🍿 משהו ארוך', hint: '20 דקות ומעלה', f: l => l.duration >= 1200 },
    { k: 'new', label: '🆕 לא ראיתי', hint: 'עוד לא נצפו', f: l => !l.watched },
    { k: 'fav', label: '★ מהמועדפים', hint: 'בטוח טוב', f: l => l.favorite },
    { k: 'old', label: '🕰️ נשכח', hint: 'נשמר לפני חודש+, לא נצפה', f: l => !l.watched && Date.now() - l.createdAt > 30 * DAY },
    { k: 'any', label: '🎲 הפתעה', hint: 'כל הספרייה', f: () => true },
  ];
  let mood = null, lastPick = 0;
  function renderTonight() {
    if (!state.links.length) { $('#moods').replaceChildren(); $('#tonightPick').replaceChildren(emptyState('🌙', 'אין עדיין מה לבחור', 'אחרי שתשמור כמה סרטונים, כאן אבחר לך אחד לפי מצב הרוח.', [['＋ הוסף קישור', quickAdd, true]])); return; }
    $('#moods').replaceChildren(...MOODS.map(m => {
      const n = state.links.filter(m.f).length;
      return h('button', { type: 'button', class: 'mood' + (mood === m.k ? ' on' : ''), disabled: !n, onclick: () => { mood = m.k; pickTonight(); renderTonight(); } },
        h('b', { text: m.label }), h('small', { text: `${m.hint} · ${n}` }));
    }));
    const res = state.links.filter(l => !l.watched && l.progress > 5).sort((a, b) => (b.lastViewed || 0) - (a.lastViewed || 0)).slice(0, 12);
    $('#resumeTitle').hidden = !res.length; $('#resumeGrid').replaceChildren(...res.map(card));
  }
  function pickTonight() {
    const m = MOODS.find(x => x.k === mood); if (!m) return;
    const pool = state.links.filter(m.f); if (!pool.length) return;
    let l = pool[Math.floor(Math.random() * pool.length)];
    if (pool.length > 1 && l.id === lastPick) l = pool[(pool.indexOf(l) + 1) % pool.length];
    lastPick = l.id;
    if (motionOK() && pool.length > 1 && !pickTonight.noReel) { spinReel(pool, l, () => { pickTonight.noReel = true; showPick(l, pool); pickTonight.noReel = false; }); return; }
    showPick(l, pool);
  }
  function spinReel(pool, l, done) {
    const N = 12, faces = Array.from({ length: N }, (_, i) => pool[(pool.indexOf(l) + i) % pool.length]);
    const R = Math.round(120 / 2 / Math.tan(Math.PI / N)) + 6;
    const reel = h('div', { class: 'reel' }, ...faces.map((f, i) => {
      const face = h('div', { class: 'face', style: { transform: `rotateX(${-i * 360 / N}deg) translateZ(${R}px)` } });
      if (f.thumbnail) face.append(h('img', { src: f.thumbnail, alt: '', referrerpolicy: 'no-referrer', draggable: 'false' }));
      face.append(h('b', { text: f.title || f.url }));
      return face;
    }));
    $('#tonightPick').replaceChildren(h('div', { class: 'reel-wrap', 'aria-hidden': 'true' }, reel));
    const turns = 3 * 360;                       // three full turns, landing on face 0 (the pick)
    let lastTick = 0;
    const anim = reel.animate([{ transform: `translateZ(-${R}px) rotateX(${-turns}deg)` }, { transform: `translateZ(-${R}px) rotateX(0deg)` }],
      { duration: 1900, easing: 'cubic-bezier(.12,.75,.2,1)', fill: 'forwards' });
    const tick = () => {                           // a little haptic click each time a poster passes the window
      if (anim.playState !== 'running') return;
      const t = anim.currentTime / 1900, k = Math.floor((1 - (1 - t) ** 3) * 36);
      if (k !== lastTick) { lastTick = k; try { navigator.vibrate?.(4); } catch { /* */ } }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    anim.finished.then(() => setTimeout(done, 180), done);
  }
  function showPick(l, pool) {
    const t = thumbEl(l, 'thumb big');
    $('#tonightPick').replaceChildren(h('div', { class: 'pick' + (motionOK() ? ' landed' : '') }, t,
      h('div', { class: 'pick-body' },
        h('h3', { text: l.title || l.url }),
        h('p', { class: 'muted', text: [src(l.source).label, l.duration ? fmtDur(l.duration) : '', l.category, (l.actors || []).slice(0, 2).join(', ')].filter(Boolean).join(' · ') }),
        h('div', { class: 'row-btns' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => openDetail(l.id) }, '▶ צפה עכשיו'),
          h('button', { type: 'button', class: 'btn', onclick: () => pickTonight() }, '🎲 עוד אחד'),
          h('button', { type: 'button', class: 'btn', onclick: () => { const ids = new Set(pool.map(x => x.id)); goVideos({}); feedFrom(state.links.filter(x => ids.has(x.id)), l.id); } }, '⇅ פיד של כל המצב')))));
  }

  // ================= LISTS (actors / studios, rename & merge) =================
  let listField = 'actors'; const sel = new Set();
  function names() { return listField === 'studio' ? (state.meta.studios || []).map(x => [x.studio, x.n]) : (state.meta.actors || []).map(x => [x.actor, x.n]); }
  function renderNames() {
    document.querySelectorAll('#listSeg [data-field]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.field === listField)));
    const q = $('#listSearch').value.trim().toLowerCase();
    const arr = names().filter(([n]) => !q || n.toLowerCase().includes(q));
    $('#nameList').replaceChildren(...(arr.length ? arr.map(([n, c]) => {
      const cb = h('input', { type: 'checkbox', checked: sel.has(n), 'aria-label': 'סימון ' + n });
      cb.addEventListener('change', () => { cb.checked ? sel.add(n) : sel.delete(n); $('#btnMergeSel').hidden = sel.size < 2; });
      return h('li', {}, cb,
        h('button', { type: 'button', class: 'nm', onclick: () => goVideos(listField === 'studio' ? { studio: n } : { actor: n }) }, h('span', { text: n }), h('small', { text: String(c) })),
        h('button', { type: 'button', class: 'mini', title: 'שינוי שם בכל הספרייה', onclick: () => renameTo([n], prompt(`שם חדש במקום "${n}" (בכל הסרטונים):`, n)) }, '✎'));
    }) : [h('li', { class: 'empty-li' }, emptyState('🎭', listField === 'studio' ? 'אין עדיין חברות הפקה' : 'אין עדיין שחקנים', 'הם מתווספים כשממלאים את השדות בכרטיס הסרטון, או כשה-AI משלים פרטים (✨).'))]));
    $('#btnMergeSel').hidden = sel.size < 2;
  }
  async function renameTo(from, to) {
    if (to == null) return; to = to.trim();
    if (!to && !confirm(`להסיר את "${from.join('", "')}" מכל הסרטונים?`)) return;
    try {
      const { changed } = await api('/api/lists/rename', { method: 'POST', body: { field: listField, from, to } });
      from.forEach(x => sel.delete(x)); toast(`עודכנו ${changed} סרטונים`);
      await reload(); $('#dupeBox').replaceChildren(); renderNames();
    } catch (e) { toast(e.message, true); }
  }
  document.querySelectorAll('#listSeg [data-field]').forEach(b => b.addEventListener('click', () => { listField = b.dataset.field; sel.clear(); $('#dupeBox').replaceChildren(); renderNames(); }));
  $('#listSearch').addEventListener('input', renderNames);
  $('#btnMergeSel').addEventListener('click', () => {
    const from = [...sel]; const counts = Object.fromEntries(names());
    const keep = from.slice().sort((a, b) => (counts[b] || 0) - (counts[a] || 0))[0];
    renameTo(from, prompt(`לאחד ${from.length} שמות לשם אחד:\n${from.join(' · ')}\n\nהשם שיישאר:`, keep));
  });
  function showGroups(groups, note) {
    const box = $('#dupeBox');
    if (!groups.length) { box.replaceChildren(h('p', { class: 'muted', text: note || 'לא נמצאו כפילויות 👌' })); return; }
    box.replaceChildren(h('p', { class: 'muted', text: `נמצאו ${groups.length} קבוצות. בחר את השם שיישאר ולחץ "אחד".` + (note ? ' ' + note : '') }),
      ...groups.map(g => {
        const s = h('select', {}, ...g.names.map(n => h('option', { value: n, selected: n === g.keep }, n)));
        return h('div', { class: 'dupe' + (g.source === 'ai' ? ' ai' : '') },
          h('span', { class: 'dn', text: (g.source === 'ai' ? '✨ ' : '') + g.names.join(' · ') }), s,
          h('button', { type: 'button', class: 'btn primary', onclick: () => renameTo(g.names, s.value) }, 'אחד'));
      }));
  }
  $('#btnDupes').addEventListener('click', async () => {
    try { const { groups } = await api(`/api/lists/duplicates?field=${listField}`); showGroups(groups); } catch (e) { toast(e.message, true); }
  });
  $('#btnDupesAI').addEventListener('click', async e => {
    const b = e.currentTarget; b.disabled = true; b.textContent = '✨ בודק…';
    try { const r = await api('/api/ai/dedupe', { method: 'POST', body: { field: listField } }); showGroups(r.groups, r.aiError ? '(AI לא זמין: ' + r.aiError + ')' : ''); }
    catch (err) { toast(err.message, true); }
    finally { b.disabled = false; b.textContent = '✨ כפילויות עם AI'; }
  });

  // ================= CHAT WITH THE LIBRARY =================
  const chat = [];
  const SUGS = ['כמה סרטונים לא ראיתי?', 'מה השחקנים שהכי מופיעים אצלי?', 'תמליץ לי על 3 סרטונים קצרים', 'מה שמרתי השבוע?'];
  function renderChat() {
    const log = $('#chatLog');
    log.replaceChildren(...(chat.length ? chat : [{ role: 'assistant', content: 'שאל אותי כל דבר על הספרייה שלך — אני רואה רק את הפרטים השמורים (כותרות, שחקנים, קטגוריות), לא את הסרטונים עצמם.' }]).map(m => {
      const el = h('div', { class: 'msg ' + (m.role === 'user' ? 'me' : 'bot') });
      String(m.content).split(/(\[#\d+\])/).forEach(part => {
        const mm = part.match(/^\[#(\d+)\]$/);
        const l = mm && state.links.find(x => x.id === Number(mm[1]));
        el.append(l ? h('button', { type: 'button', class: 'ref', onclick: () => { $('#chatDlg').close(); openDetail(l.id); } }, '▶ ' + (l.title || '#' + l.id).slice(0, 50)) : document.createTextNode(part));
      });
      return el;
    }));
    $('#chatSugs').replaceChildren(...(chat.length ? [] : SUGS.map(q => h('button', { type: 'button', class: 'chip', onclick: () => askChat(q) }, q))));
    log.scrollTop = log.scrollHeight;
  }
  async function askChat(q) {
    chat.push({ role: 'user', content: q }); chat.push({ role: 'assistant', content: '…' }); renderChat();
    try { const { answer } = await api('/api/ai/chat', { method: 'POST', body: { messages: chat.slice(0, -1) } }); chat[chat.length - 1].content = answer; }
    catch (e) { chat[chat.length - 1].content = /מפתח|key/i.test(e.message) ? 'כדי לשוחח צריך להוסיף מפתח AI בהגדרות.' : 'שגיאה: ' + e.message; }
    renderChat();
  }
  $('#btnChat').addEventListener('click', () => { renderChat(); $('#chatDlg').showModal(); setTimeout(() => $('#chatForm').elements.q.focus(), 50); });
  $('#chatForm').addEventListener('submit', e => { e.preventDefault(); const i = e.currentTarget.elements.q; const q = i.value.trim(); if (!q) return; i.value = ''; askChat(q); });

  // ================= PRIVACY =================
  const prefs = {
    get blur() { return store.get('blur', true); }, get disguise() { return store.get('disguise', ''); },
    get panic() { return store.get('panic', true); }, get shake() { return store.get('shake', false); },
    get panicMode() { return store.get('panicMode', 'lock'); }, get leave() { return store.get('leave', false); }, get offline() { return store.get('offline', false); },
  };
  const svgIcon = body => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`);
  const DISGUISES = {
    doc: { title: 'מסמך ללא שם', icon: svgIcon('<path d="M14 4h26l12 12v42a2 2 0 0 1-2 2H14a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="#4285f4"/><path d="M40 4v12h12z" fill="#a1c2fa"/><rect x="20" y="28" width="24" height="4" fill="#fff"/><rect x="20" y="36" width="24" height="4" fill="#fff"/><rect x="20" y="44" width="16" height="4" fill="#fff"/>') },
    weather: { title: 'מזג האוויר', icon: svgIcon('<circle cx="26" cy="24" r="12" fill="#fbbc04"/><path d="M20 52h28a10 10 0 0 0 0-20 14 14 0 0 0-27 4 8 8 0 0 0-1 16z" fill="#e8eaed"/>') },
    calc: { title: 'מחשבון', icon: svgIcon('<rect x="12" y="4" width="40" height="56" rx="6" fill="#5f6368"/><rect x="18" y="10" width="28" height="12" rx="2" fill="#e8f0fe"/><g fill="#fff"><circle cx="22" cy="32" r="3"/><circle cx="32" cy="32" r="3"/><circle cx="42" cy="32" r="3"/><circle cx="22" cy="42" r="3"/><circle cx="32" cy="42" r="3"/><circle cx="22" cy="52" r="3"/><circle cx="32" cy="52" r="3"/></g><rect x="39" y="39" width="6" height="16" rx="3" fill="#8ab4f8"/>') },
  };
  function applyPrivacy() {
    document.body.classList.toggle('blur', prefs.blur);
    const d = DISGUISES[prefs.disguise];
    document.title = d ? d.title : 'PandaVideosLinks';
    $('#favicon').href = d ? d.icon : '/icon.svg';
    document.querySelector('link[rel="apple-touch-icon"]')?.setAttribute('href', d ? d.icon : '/icon-192.png');
  }
  // keep the disguised title even if something else changes it
  new MutationObserver(() => { const d = DISGUISES[prefs.disguise]; if (d && document.title !== d.title) document.title = d.title; }).observe(document.querySelector('title'), { childList: true });

  function saveOffline() {
    if (!prefs.offline || !('caches' in window)) return;
    caches.open(OFFLINE).then(async c => {
      await c.put('/api/links', new Response(JSON.stringify({ links: state.links }), { headers: { 'Content-Type': 'application/json' } }));
      await c.put('/api/meta', new Response(JSON.stringify(state.meta), { headers: { 'Content-Type': 'application/json' } }));
      await c.put('/api/collections', new Response(JSON.stringify({ collections: state.collections }), { headers: { 'Content-Type': 'application/json' } }));
      const thumbs = state.links.map(l => l.thumbnail).filter(u => u && u.startsWith('/thumbs/')).slice(0, 400);
      for (const u of thumbs) if (!(await c.match(u))) { try { const r = await fetch(u, { credentials: 'same-origin' }); if (r.ok) await c.put(u, r); } catch { break; } }
    }).catch(() => {});
  }

  // ---- panic ----
  let panicking = false;
  async function panic() {
    if (panicking) return; panicking = true;
    $('#panicCover').hidden = false;                       // hide the screen at once
    document.querySelectorAll('video').forEach(v => { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* */ } });
    $('#player').replaceChildren(); $('#feedScroll')?.replaceChildren();
    wipeOffline();
    const out = fetch('/api/logout', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    if (prefs.panicMode === 'google') { history.replaceState(null, '', '/'); location.replace('https://www.google.com/'); return; }
    await Promise.race([out, new Promise(r => setTimeout(r, 400))]);
    try { const st = await api('/api/state'); state.methods = { pattern: st.pattern, passkey: st.passkey }; } catch { /* keep */ }
    showLock({ setup: false }); $('#panicCover').hidden = true; panicking = false;
  }
  let lastLogoTap = 0;
  $('#logo').addEventListener('click', () => { const n = Date.now(); if (prefs.panic && n - lastLogoTap < 400) panic(); lastLogoTap = n; });
  $('#logo').addEventListener('dblclick', e => e.preventDefault());
  let lastEsc = 0;
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !prefs.panic || $('#app').hidden) return;
    const n = Date.now(); if (n - lastEsc < 600) { lastEsc = 0; panic(); } else lastEsc = n;
  }, true);
  // shake: 3 strong movements with direction changes within 1 second (opt-in)
  const shakes = []; let lastSign = 0;
  function onMotion(e) {
    if (!prefs.panic || !prefs.shake || $('#app').hidden) return;
    const a = e.acceleration && e.acceleration.x != null ? e.acceleration : e.accelerationIncludingGravity; if (!a) return;
    const g = e.acceleration && e.acceleration.x != null ? 0 : 9.8;
    const mag = Math.hypot(a.x || 0, a.y || 0, a.z || 0) - g;
    const axis = Math.abs(a.x || 0) > Math.abs(a.y || 0) ? a.x : a.y; const sign = Math.sign(axis || 0);
    if (mag > 14 && sign && sign !== lastSign) {
      lastSign = sign; const n = Date.now(); shakes.push(n);
      while (shakes.length && n - shakes[0] > 1000) shakes.shift();
      if (shakes.length >= 3) { shakes.length = 0; panic(); }
    }
  }
  addEventListener('devicemotion', onMotion);
  // lock when leaving to another app / tab (opt-in)
  document.addEventListener('visibilitychange', () => { if (document.hidden && prefs.leave && !$('#app').hidden) lockNow(); });
  addEventListener('pagehide', () => { if (prefs.leave && !$('#app').hidden) fetch('/api/logout', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {}); });

  // ---- privacy settings UI ----
  function fillPrivacy() {
    $('#optBlur').checked = prefs.blur; $('#optDisguise').value = prefs.disguise; $('#optPanic').checked = prefs.panic;
    $('#optShake').checked = prefs.shake; $('#optPanicMode').value = prefs.panicMode; $('#optLeave').checked = prefs.leave; $('#optOffline').checked = prefs.offline;
    $('#optShake').disabled = !prefs.panic || !('DeviceMotionEvent' in window);
  }
  $('#btnSettings').addEventListener('click', fillPrivacy);
  $('#optBlur').addEventListener('change', e => { store.set('blur', e.target.checked); applyPrivacy(); });
  $('#optDisguise').addEventListener('change', e => { store.set('disguise', e.target.value); applyPrivacy(); toast('הלשונית עודכנה'); });
  $('#optPanic').addEventListener('change', e => { store.set('panic', e.target.checked); fillPrivacy(); });
  $('#optPanicMode').addEventListener('change', e => store.set('panicMode', e.target.value));
  $('#optLeave').addEventListener('change', e => store.set('leave', e.target.checked));
  $('#optShake').addEventListener('change', async e => {
    const on = e.target.checked;
    if (on && typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      try { if (await DeviceMotionEvent.requestPermission() !== 'granted') { e.target.checked = false; return toast('לא התקבלה הרשאה לחיישן התנועה', true); } }
      catch { e.target.checked = false; return toast('לא התקבלה הרשאה לחיישן התנועה', true); }
    }
    store.set('shake', on); toast(on ? 'ניעור פעיל — נער 3 פעמים מהר' : 'ניעור כבוי');
  });
  $('#optOffline').addEventListener('change', e => { store.set('offline', e.target.checked); if (e.target.checked) { saveOffline(); toast('עותק נשמר במכשיר · יימחק בנעילה'); } else { wipeOffline(); toast('העותק נמחק מהמכשיר'); } });
  $('#btnPanicTest').addEventListener('click', () => {
    if (!confirm(prefs.panicMode === 'google' ? 'הבדיקה תנעל עכשיו ותעבור לגוגל. להמשיך?' : 'הבדיקה תנעל עכשיו את המערכת. להמשיך?')) return;
    $('#settings').close(); panic();
  });
  applyPrivacy();

  // ================= QUICK ADD (＋) =================
  const URL_RE = /https?:\/\/[^\s<>"']+/i;
  async function quickAdd() {
    let clip = '';
    try { clip = (await navigator.clipboard.readText()) || ''; } catch { /* permission refused or unsupported */ }
    const m = clip.match(URL_RE);
    setTab('videos');
    const inp = $('#addUrl');
    $('.adder').classList.remove('flash'); void $('.adder').offsetWidth; $('.adder').classList.add('flash');
    $('.adder').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (m) { inp.value = m[0]; doPreview(); toast('נמצא קישור בלוח — בדוק ולחץ "שמור"'); }
    else { inp.value = ''; setTimeout(() => inp.focus(), 250); toast('הדבק כאן קישור לסרטון'); }
  }
  $('#fab').addEventListener('click', quickAdd);
  $('#bAdd').addEventListener('click', quickAdd);
  // the ＋ button lives outside #app: show it only while unlocked and not inside the feed/cleanup
  const syncFab = () => { $('#fab').hidden = $('#app').hidden || !$('#feed').hidden || !$('#clean').hidden; };
  new MutationObserver(syncFab).observe($('#app'), { attributes: true, attributeFilter: ['hidden'] });
  new MutationObserver(syncFab).observe($('#feed'), { attributes: true, attributeFilter: ['hidden'] });

  // ================= CLEANUP MODE (swipe cards) =================
  const KEPT = 'kept';
  const cl = { pool: 'old', list: [], i: 0, hist: [], del: [] };
  function cleanPool() {
    const kept = new Set(store.get(KEPT, []));
    const old = Date.now() - 30 * 86400e3;
    return state.links.filter(l => !l.watched && !l.favorite && !kept.has(l.id) && (cl.pool === 'all' || l.createdAt < old)).sort((a, b) => a.createdAt - b.createdAt);
  }
  function openClean() {
    cl.list = cleanPool(); cl.i = 0; cl.hist = []; cl.del = [];
    $('#cleanDone').hidden = true;
    $('#clean').hidden = false; document.body.style.overflow = 'hidden'; syncFab();
    document.querySelectorAll('#cleanSeg [data-pool]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.pool === cl.pool)));
    renderClean();
  }
  function closeClean(force) {
    if (!force && cl.del.length) return confirmClean();
    $('#clean').hidden = true; document.body.style.overflow = ''; $('#cleanDone').hidden = true; syncFab(); reload().catch(() => {});
  }
  const ago = ms => { const d = Math.floor((Date.now() - ms) / 86400e3); return d < 1 ? 'היום' : d < 30 ? `לפני ${d} ימים` : d < 365 ? `לפני ${Math.round(d / 30)} חודשים` : 'לפני יותר משנה'; };
  function renderClean() {
    const st = $('#cleanStack'); const left = cl.list.length - cl.i;
    $('#cleanCount').textContent = left > 0 ? `${left} לבדיקה · ${cl.del.length} למחיקה` : '';
    $('#cUndo').disabled = !cl.hist.length;
    if (left <= 0) { st.replaceChildren(); return confirmClean(); }
    st.replaceChildren(...cl.list.slice(cl.i, cl.i + 3).reverse().map((l, k, arr) => {
      const top = k === arr.length - 1;
      const c = h('div', { class: 'ccard' + (top ? ' top' : ''), style: { '--d': arr.length - 1 - k } },
        thumbEl(l, 'thumb big'),
        h('div', { class: 'cc-body' }, h('h3', { text: l.title || l.url }),
          h('p', { class: 'muted', text: [src(l.source).label, l.duration ? fmtDur(l.duration) : '', l.category, 'נשמר ' + ago(l.createdAt)].filter(Boolean).join(' · ') })),
        h('span', { class: 'stamp keep', text: 'שומר' }), h('span', { class: 'stamp del', text: 'מחק' }));
      if (top) swipeCard(c);
      return c;
    }));
  }
  function swipeCard(c) {
    let x0 = 0, y0 = 0, dx = 0, on = false;
    c.addEventListener('pointerdown', e => { on = true; x0 = e.clientX; y0 = e.clientY; dx = 0; c.setPointerCapture(e.pointerId); c.classList.add('drag'); });
    c.addEventListener('pointermove', e => {
      if (!on) return; dx = e.clientX - x0; const dy = e.clientY - y0;
      c.style.transform = `translate(${dx}px, ${dy * 0.2}px) rotate(${dx / 18}deg)`;
      c.classList.toggle('k', dx > 40); c.classList.toggle('d', dx < -40);
    });
    const up = () => { if (!on) return; on = false; c.classList.remove('drag');
      if (dx > 100) decide('keep'); else if (dx < -100) decide('del'); else { c.style.transform = ''; c.classList.remove('k', 'd'); } };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  }
  function decide(kind) {
    const l = cl.list[cl.i]; if (!l) return;
    const c = $('#cleanStack .ccard.top');
    if (c) { c.style.transition = 'transform .25s, opacity .25s'; c.style.transform = `translateX(${kind === 'keep' ? 120 : -120}%) rotate(${kind === 'keep' ? 18 : -18}deg)`; c.style.opacity = '0'; }
    cl.hist.push({ id: l.id, kind });
    if (kind === 'keep') store.set(KEPT, [...new Set([...store.get(KEPT, []), l.id])]); else cl.del.push(l.id);
    try { navigator.vibrate?.(kind === 'del' ? [10, 30, 10] : 10); } catch { /* */ }
    cl.i++; setTimeout(renderClean, 200);
  }
  function undoClean() {
    const last = cl.hist.pop(); if (!last) return;
    if (last.kind === 'keep') store.set(KEPT, store.get(KEPT, []).filter(x => x !== last.id)); else cl.del = cl.del.filter(x => x !== last.id);
    cl.i--; $('#cleanDone').hidden = true; renderClean();
  }
  function confirmClean() {
    const box = $('#cleanDone'); box.hidden = false;
    box.style.top = ($('.clean-top').getBoundingClientRect().bottom + 10) + 'px';   // never cover the close button / pool switch
    const n = cl.del.length;
    if (!n) {
      const acts = [['סגור', () => closeClean(true), true]];
      if (!cl.list.length && cl.pool === 'old') acts.unshift(['הצג את כל מה שלא נצפה', () => { cl.pool = 'all'; openClean(); }, true]);
      if (!cl.list.length && store.get(KEPT, []).length) acts.push(['אפס את "שמור" והתחל מחדש', () => { store.set(KEPT, []); openClean(); }]);
      box.replaceChildren(emptyState('✨', cl.list.length ? 'סיימת!' : 'אין מה לנקות', cl.list.length ? 'לא סימנת שום דבר למחיקה.' : (cl.pool === 'old' ? 'אין סרטונים ישנים (30+ יום) שלא נצפו.' : 'כל הסרטונים נצפו, במועדפים או סומנו "שמור".'), acts));
      return;
    }
    const titles = cl.del.map(id => state.links.find(l => l.id === id)?.title || '#' + id);
    box.replaceChildren(h('div', { class: 'empty-card' }, h('div', { class: 'e-icon', text: '🗑' }),
      h('h3', { text: `למחוק ${n} סרטונים?` }),
      h('p', { text: 'המחיקה סופית ולא ניתן לשחזר (אלא מגיבוי). אלה הסרטונים:' }),
      h('ul', { class: 'del-list' }, ...titles.slice(0, 30).map(t => h('li', { text: t })), titles.length > 30 ? h('li', { text: `ועוד ${titles.length - 30}…` }) : null),
      h('div', { class: 'row-btns' },
        h('button', { type: 'button', class: 'btn danger', onclick: async e => {
          e.currentTarget.disabled = true; let ok = 0;
          for (const id of cl.del) { try { await api(`/api/links/${id}`, { method: 'DELETE' }); ok++; } catch { /* keep going */ } }
          toast(`נמחקו ${ok} סרטונים`); cl.del = []; closeClean(true);
        } }, `🗑 כן, מחק ${n}`),
        h('button', { type: 'button', class: 'btn', onclick: () => { box.hidden = true; if (cl.i >= cl.list.length) undoClean(); } }, '↩ חזור'),
        h('button', { type: 'button', class: 'btn', onclick: () => { cl.del = []; closeClean(true); } }, 'צא בלי למחוק'))));
  }
  $('#btnClean').addEventListener('click', openClean);
  $('#cleanClose').addEventListener('click', () => closeClean(false));
  $('#cKeep').addEventListener('click', () => decide('keep'));
  $('#cDel').addEventListener('click', () => decide('del'));
  $('#cUndo').addEventListener('click', undoClean);
  document.querySelectorAll('#cleanSeg [data-pool]').forEach(b => b.addEventListener('click', () => { cl.pool = b.dataset.pool; openClean(); }));
  addEventListener('keydown', e => {
    if ($('#clean').hidden) return;
    if (e.key === 'ArrowRight') decide('keep'); else if (e.key === 'ArrowLeft') decide('del');
    else if (e.key === 'Backspace' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) undoClean(); else if (e.key === 'Escape') closeClean(false);
  });

  // ================= COLOR THEMES =================
  const THEME_BG = { '': '#070708', purple: '#07060d', gray: '#0a0a0b' };
  function applyTheme() {
    const t = store.get('theme', '');
    if (t) document.documentElement.dataset.acc = t; else delete document.documentElement.dataset.acc;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_BG[t] || THEME_BG['']);
  }
  $('#optTheme').addEventListener('change', e => { store.set('theme', e.target.value); applyTheme(); });
  $('#btnSettings').addEventListener('click', () => { $('#optTheme').value = store.get('theme', ''); });
  applyTheme();


  // ================= v1.5 EFFECTS =================
  function motionOK() { return !matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function sparks(el) {
    if (!motionOK()) return;
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + Math.random() * .4, d = 30 + Math.random() * 26;
      const s = h('span', { class: 'spark', style: { left: cx + 'px', top: cy + 'px' } }); document.body.append(s);
      s.animate([{ transform: 'translate(-50%,-50%) scale(1)', opacity: 1 }, { transform: `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d}px)) scale(.2)`, opacity: 0 }],
        { duration: 520 + Math.random() * 200, easing: 'cubic-bezier(.16,1,.3,1)' }).finished.then(() => s.remove(), () => s.remove());
    }
    try { navigator.vibrate?.(12); } catch { /* */ }
  }
  // 3D tilt + glare on cards, and the projector light — desktop pointers only
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let cur = null, raf = 0, ev = null;
    const frame = () => {
      raf = 0; if (!ev) return;
      $('#app').style.setProperty('--mx', ev.clientX + 'px'); $('#app').style.setProperty('--my', ev.clientY + 'px');
      const c = ev.target.closest?.('.card:not(.skel)');
      if (c !== cur) { if (cur) { cur.classList.remove('tilt'); cur.classList.add('settle'); cur.style.removeProperty('--rx'); cur.style.removeProperty('--ry'); const o = cur; setTimeout(() => o.classList.remove('settle'), 600); } cur = c; }
      if (!c || !motionOK()) return;
      const r = c.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width, py = (ev.clientY - r.top) / r.height;
      c.classList.add('tilt'); c.classList.remove('settle');
      c.style.setProperty('--ry', ((px - .5) * 10).toFixed(2) + 'deg'); c.style.setProperty('--rx', ((.5 - py) * 8).toFixed(2) + 'deg');
      c.style.setProperty('--gx', (px * 100).toFixed(1) + '%'); c.style.setProperty('--gy', (py * 100).toFixed(1) + '%');
    };
    addEventListener('pointermove', e => { ev = e; if (!raf) raf = requestAnimationFrame(frame); }, { passive: true });
  }
  // the top bar turns to frosted glass once the page scrolls
  addEventListener('scroll', () => { const t = document.querySelector('.app .top'); if (t) t.classList.toggle('scrolled', scrollY > 8); }, { passive: true });

  // ================= BOOT =================
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  (async () => {
    try {
      const s = await api('/api/state');
      $('#ver').textContent = `PandaVideosLinks v${s.version}`;
      state.methods = { pattern: !!s.pattern, passkey: !!s.passkey };
      if (s.authed) { $('#lock').hidden = true; await enterApp(); }
      else showLock({ setup: s.setup });
    } catch { showLock({ setup: false }); $('#lockSub').textContent = 'אין חיבור לשרת — נסה שוב כשיש אינטרנט'; }
  })();
})();
