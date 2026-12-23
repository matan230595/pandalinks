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
    links: [], meta: { categories: [], sources: [], total: 0 },
    f: { q: '', source: '', category: '', fav: false, unwatched: false, sort: store.get('sort', 'new') },
    view: store.get('view', 'grid'), current: null, preview: null, setup: false,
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
    $('#pw2').hidden = !state.setup; $('#pw2').required = state.setup;
    $('#pw').autocomplete = state.setup ? 'new-password' : 'current-password';
    $('#lockBtn').textContent = state.setup ? 'יצירת סיסמה וכניסה' : 'כניסה';
    $('#lockSub').textContent = state.setup ? 'הגדרת סיסמה ראשונה — לפחות 8 תווים' : 'הספרייה הפרטית שלך';
    $('#lockErr').textContent = ''; $('#pw').value = ''; $('#pw2').value = '';
    startCore();
    setTimeout(() => $('#pw').focus(), 50);
  }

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
      state.setup = false;
      $('#lock').classList.add('unlocking');
      setTimeout(() => { $('#lock').hidden = true; stopCore(); }, 520);
      await enterApp();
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
    $('#sort').value = state.f.sort;
    $('#count').textContent = state.meta.total ? `${state.meta.total} קישורים` : '';
  }

  function setF(k, v) { state.f[k] = v; if (k === 'sort') store.set('sort', v); renderFilters(); render(); }

  function filtered() {
    const f = state.f; const q = f.q.trim().toLowerCase();
    let arr = state.links.filter(l =>
      (!f.source || l.source === f.source) && (!f.category || l.category === f.category) &&
      (!f.fav || l.favorite) && (!f.unwatched || !l.watched) &&
      (!q || [l.title, l.description, l.author, l.category, l.notes, l.url, l.siteName, ...(l.tags || [])].some(s => s && s.toLowerCase().includes(q))));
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
          l.author ? h('span', { text: l.author }) : h('span', { text: l.siteName || '' }),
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
    const form = h('form', { class: 'edit' },
      ...notes,
      h('label', {}, 'כותרת', h('input', { name: 'title', value: p.title || '', maxlength: 300 })),
      h('label', {}, 'קטגוריה', h('input', { name: 'category', list: 'catList', maxlength: 60, placeholder: 'למשל: מוזיקה', value: store.get('lastCat', '') })),
      h('label', {}, 'תגיות', h('input', { name: 'tags', placeholder: 'מופרדות בפסיק' })),
      h('label', {}, 'הערות', h('textarea', { name: 'notes', rows: 2 })),
      h('div', { class: 'edit-actions' },
        h('button', { class: 'btn primary', type: 'submit', disabled: !!dup }, 'שמור בספרייה'),
        h('button', { class: 'btn', type: 'button', onclick: closePreview }, 'ביטול')));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(form); const btn = form.querySelector('[type=submit]'); btn.disabled = true;
      try {
        const body = { url: p.url, title: fd.get('title'), category: fd.get('category'), tags: fd.get('tags'), notes: fd.get('notes') };
        await api('/api/links', { method: 'POST', body });
        store.set('lastCat', String(fd.get('category') || ''));
        toast('נשמר ✓');
        closePreview(); $('#addUrl').value = '';
        await reload();
      } catch (err) { toast(err.message, true); btn.disabled = false; }
    });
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
    patch({ title: el.title.value, category: el.category.value, tags: el.tags.value, notes: el.notes.value }, 'נשמר ✓');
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

  // ================= SETTINGS =================
  $('#pwForm').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.currentTarget;
    try { await api('/api/password', { method: 'POST', body: { current: f.elements.current.value, next: f.elements.next.value } }); f.reset(); toast('הסיסמה עודכנה'); }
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
      if (s.authed) { $('#lock').hidden = true; await enterApp(); }
      else showLock({ setup: s.setup });
    } catch { showLock({ setup: false }); }
  })();
})();
