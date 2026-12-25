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
    f: { q: '', source: '', category: '', actor: '', studio: '', fav: false, unwatched: false, sort: store.get('sort', 'new') },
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
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET', credentials: 'same-origin',
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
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
    $('#player').replaceChildren();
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
    $('#lock').classList.add('unlocking');
    setTimeout(() => { $('#lock').hidden = true; stopCore(); }, 520);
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

  async function lockNow() {
    try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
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
    const [l, m] = await Promise.all([api('/api/links'), api('/api/meta')]);
    state.links = l.links; state.meta = m;
    renderFilters(); render();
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
    $('#count').textContent = state.meta.total ? `${state.meta.total} קישורים` : '';
  }

  function setF(k, v) { state.f[k] = v; if (k === 'sort') store.set('sort', v); renderFilters(); render(); }

  function filtered() {
    const f = state.f; const q = f.q.trim().toLowerCase();
    let arr = state.links.filter(l =>
      (!f.source || l.source === f.source) && (!f.category || l.category === f.category) &&
      (!f.actor || (l.actors || []).includes(f.actor)) && (!f.studio || l.studio === f.studio) &&
      (!f.fav || l.favorite) && (!f.unwatched || !l.watched) &&
      (!q || [l.title, l.description, l.author, l.category, l.notes, l.url, l.siteName, l.studio, ...(l.tags || []), ...(l.actors || [])].some(s => s && s.toLowerCase().includes(q))));
    if (f.sort === 'old') arr = arr.slice().sort((a, b) => a.createdAt - b.createdAt);
    else if (f.sort === 'title') arr = arr.slice().sort((a, b) => (a.title || '').localeCompare(b.title || '', 'he'));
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
      const img = h('img', { src: l.thumbnail, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
      img.addEventListener('error', () => img.replaceWith(ph));
      box.append(img);
    } else box.append(ph);
    return box;
  }

  function card(l) {
    const s = src(l.source);
    const t = thumbEl(l);
    t.append(...[
      h('span', { class: 'badge' }, h('span', { class: 'dot', style: { '--c': s.c } }), s.label),
      l.embed?.type && l.embed.type !== 'none' ? h('span', { class: 'play', 'aria-hidden': 'true', text: '▶' }) : null,
      l.duration ? h('span', { class: 'dur', text: fmtDur(l.duration) }) : null,
      l.favorite ? h('span', { class: 'fav-mark', text: '★' }) : null,
      l.watched ? h('span', { class: 'seen-mark', text: '✓ נצפה' }) : null,
    ].filter(Boolean));
    return h('button', { class: 'card' + (l.watched ? ' watched' : ''), onclick: () => openDetail(l.id), 'aria-label': l.title || l.url },
      t,
      h('span', { class: 'card-body' },
        h('h3', { text: l.title || l.url }),
        h('span', { class: 'sub' },
          l.category ? h('span', { class: 'cat', text: l.category }) : null,
          l.actors?.length || l.studio ? h('span', { class: 'who', text: [l.actors?.slice(0, 2).join(', '), l.studio].filter(Boolean).join(' · ') })
            : l.author ? h('span', { text: l.author }) : h('span', { text: l.siteName || '' }),
          h('span', { text: '· ' + fmtDate(l.createdAt) })),
        l.tags?.length ? h('span', { class: 'tags' }, ...l.tags.slice(0, 4).map(t => h('span', { class: 'tag', text: '#' + t }))) : null,
      ));
  }

  function render() {
    const arr = filtered();
    $('#grid').replaceChildren(...arr.map(card));
    const empty = $('#empty');
    if (!state.links.length) { empty.hidden = false; empty.textContent = 'עוד אין כאן קישורים. הדבק למעלה קישור לסרטון כדי להתחיל.'; }
    else if (!arr.length) { empty.hidden = false; empty.textContent = 'אין תוצאות לסינון הזה.'; }
    else empty.hidden = true;
  }

  function applyView() {
    $('#grid').classList.toggle('list', state.view === 'list');
    $('#btnView').textContent = state.view === 'list' ? '▦' : '☰';
  }

  // ---------- filters wiring ----------
  let qT;
  $('#search').addEventListener('input', e => { clearTimeout(qT); qT = setTimeout(() => setF('q', e.target.value), 120); });
  $('#catFilter').addEventListener('change', e => setF('category', e.target.value));
  $('#actorFilter').addEventListener('change', e => setF('actor', e.target.value));
  $('#studioFilter').addEventListener('change', e => setF('studio', e.target.value));
  $('#sort').addEventListener('change', e => setF('sort', e.target.value));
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
    if (l.thumbnail) wrap.append(h('img', { src: l.thumbnail, alt: '', referrerpolicy: 'no-referrer' }));
    else wrap.append(h('div', { class: 'ph-big', text: src(l.source).label }));
    wrap.append(h('div', { class: 'msg', text: 'המקור הזה לא מאפשר צפייה בתוך המערכת. לחץ "פתח במקור".' }));
    return wrap;
  }

  function openDetail(id) {
    const l = state.links.find(x => x.id === id);
    if (!l) return;
    state.current = l;
    closePreview();
    fillDetail(l, true);
    const d = $('#detail');
    if (!d.open) d.showModal();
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
    $('#dFav').classList.toggle('on', l.favorite); $('#dFav').textContent = l.favorite ? '★ במועדפים' : '☆ מועדף';
    $('#dWatched').classList.toggle('on', l.watched); $('#dWatched').textContent = l.watched ? '✓ נצפה' : '◌ סמן כנצפה';
    const f = $('#editForm');
    const el = f.elements; el.title.value = l.title || ''; el.category.value = l.category || ''; el.tags.value = (l.tags || []).join(', '); el.notes.value = l.notes || '';
    el.actors.value = (l.actors || []).join(', '); el.studio.value = l.studio || '';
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
      Object.assign(l, link); state.current = l;
      fillDetail(l, false); render();
      if (msg) toast(msg);
      api('/api/meta').then(m => { state.meta = m; renderFilters(); }).catch(() => {});
    } catch (e) { toast(e.message, true); }
  }
  $('#dFav').addEventListener('click', () => patch({ favorite: !state.current.favorite }));
  $('#dWatched').addEventListener('click', () => patch({ watched: !state.current.watched }));
  $('#editForm').addEventListener('submit', e => {
    e.preventDefault(); const el = e.currentTarget.elements;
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
  function openFeed(startId) {
    const list = filtered();                       // exactly the list the user is filtering right now
    if (!list.length) return;
    feed.list = list;
    const start = Math.max(0, list.findIndex(x => x.id === startId));
    $('#detail').open && $('#detail').close();
    const scroll = $('#feedScroll');
    scroll.replaceChildren(...list.map((l, i) => slideEl(l, i)));
    $('#feed').hidden = false; document.body.style.overflow = 'hidden';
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
    return sl;
  }
  function posterInto(stage, l) {
    stage.replaceChildren(l.thumbnail ? h('img', { class: 'poster', src: l.thumbnail, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' }) : h('div', { class: 'ph-big', text: src(l.source).label }));
  }
  function slideActs(l) {
    const b = (txt, sub, on, fn, title) => { const x = h('button', { type: 'button', class: on ? 'on' : null, title, 'aria-label': title }, txt, h('small', { text: sub })); x.addEventListener('click', fn); return x; };
    return h('div', { class: 'slide-acts' },
      b('★', 'מועדף', l.favorite, () => feedPatch(l, { favorite: !l.favorite }), 'מועדף'),
      b('✓', 'נצפה', l.watched, () => feedPatch(l, { watched: !l.watched }), 'נצפה'),
      b('ⓘ', 'פרטים', false, () => { pauseActive(); openDetail(l.id); }, 'פרטים'),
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
    if (e.key === 'Escape') closeFeed();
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
  function applySuggestion(form, sug, autoTitle) {
    const el = form.elements; const changed = [];
    const set = (name, val) => { if (!el[name] || !val) return; el[name].value = val; el[name].classList.add('ai-filled'); changed.push(name); };
    if (sug.title && (!el.title.value.trim() || el.title.value.trim() === (autoTitle || '').trim())) set('title', sug.title);
    if (sug.category && !el.category.value.trim()) set('category', sug.category);
    if (sug.studio && !el.studio.value.trim()) set('studio', sug.studio);
    const merge = (name, arr) => { if (!arr?.length) return; const cur = el[name].value.split(/[,،]/).map(x => x.trim()).filter(Boolean); const next = [...new Set([...cur, ...arr])]; if (next.length > cur.length) set(name, next.join(', ')); };
    merge('actors', sug.actors); merge('tags', sug.tags);
    if (sug.notes && !el.notes.value.trim()) set('notes', sug.notes);
    setTimeout(() => form.querySelectorAll('.ai-filled').forEach(x => x.classList.remove('ai-filled')), 4000);
    return changed;
  }
  async function runAI(btn, form, target, autoTitle) {
    const el = form.elements; btn.disabled = true; const label = btn.textContent; btn.textContent = '✨ חושב…';
    try {
      const current = { title: el.title.value, category: el.category.value, actors: el.actors.value, studio: el.studio.value, tags: el.tags.value, notes: el.notes.value };
      const r = await api('/api/ai/complete', { method: 'POST', body: { ...target, current } });
      const changed = applySuggestion(form, r.suggestion, autoTitle);
      const dropped = (r.suggestion.dropped?.actors || 0) + (r.suggestion.dropped?.studio || 0);
      let note = form.querySelector('.ai-note');
      if (!note) { note = h('p', { class: 'ai-note' }); btn.after(note); }
      note.textContent = `${changed.length ? 'מולא ע״י ' : 'אין מה להוסיף — '}${r.used.label}${dropped ? ` · ${dropped} שמות לא נכנסו כי לא מופיעים במקור` : ''}. בדוק לפני שמירה.`;
    } catch (e) { toast(e.message, true); }
    finally { btn.disabled = false; btn.textContent = label; }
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

  // ================= BOOT =================
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  (async () => {
    try {
      const s = await api('/api/state');
      $('#ver').textContent = `PandaVideosLinks v${s.version}`;
      state.methods = { pattern: !!s.pattern, passkey: !!s.passkey };
      if (s.authed) { $('#lock').hidden = true; await enterApp(); }
      else showLock({ setup: s.setup });
    } catch { showLock({ setup: false }); }
  })();
})();
