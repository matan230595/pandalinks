'use strict';
// Multi-provider AI with automatic failover. Keys live only on the server; the browser sees the last 4 characters.
const { safeFetch } = require('./safefetch');

// 3 wire formats cover all 10 providers. Default models are suggestions — each key can set its own.
const PROVIDERS = {
  anthropic: { label: 'Claude', kind: 'anthropic', base: 'https://api.anthropic.com', model: 'claude-haiku-5-5' },
  openai: { label: 'OpenAI', kind: 'openai', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  gemini: { label: 'Gemini', kind: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash' },
  openrouter: { label: 'OpenRouter', kind: 'openai', base: 'https://openrouter.ai/api/v1', model: 'openrouter/auto' },
  nvidia: { label: 'NVIDIA', kind: 'openai', base: 'https://integrate.api.nvidia.com/v1', model: 'meta/llama-3.3-70b-instruct' },
  grok: { label: 'Grok (xAI)', kind: 'openai', base: 'https://api.x.ai/v1', model: 'grok-3-mini' },
  groq: { label: 'Groq', kind: 'openai', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  mistral: { label: 'Mistral', kind: 'openai', base: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
  deepseek: { label: 'DeepSeek', kind: 'openai', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  custom: { label: 'ספק מותאם (OpenAI-compatible)', kind: 'openai', base: '', model: '' },
};
const baseOf = (p, key) => (key.base_url || process.env[`AI_BASE_${p.toUpperCase()}`] || PROVIDERS[p].base).replace(/\/$/, '');

async function post(url, headers, body, timeout = 40000) {
  const r = await safeFetch(url, { method: 'POST', body: JSON.stringify(body), timeout, maxBytes: 3_000_000,
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers } });
  let j = null; try { j = JSON.parse(r.body.toString('utf8')); } catch { /* non-JSON */ }
  if (r.status >= 400) {
    const msg = j?.error?.message || j?.error?.type || j?.message || `HTTP ${r.status}`;
    throw Object.assign(new Error(String(msg).slice(0, 200)), { status: r.status });
  }
  if (!j) throw new Error('תשובה לא תקינה מהספק');
  return j;
}

async function callOne(key, system, user) {
  const p = PROVIDERS[key.provider]; if (!p) throw new Error('ספק לא מוכר');
  const model = key.model || p.model; const base = baseOf(key.provider, key);
  if (!base || !model) throw new Error('חסרים כתובת או מודל לספק המותאם');
  if (p.kind === 'anthropic') {
    const j = await post(`${base}/v1/messages`, { 'x-api-key': key.api_key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 900, temperature: 0.2, system, messages: [{ role: 'user', content: user }] });
    return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  }
  if (p.kind === 'gemini') {
    const j = await post(`${base}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key.api_key },
      { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 900, responseMimeType: 'application/json' } });
    return (j.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('');
  }
  const extra = key.provider === 'openrouter' ? { 'HTTP-Referer': 'https://p-links.panda-il.com', 'X-Title': 'PandaLinks' } : {};
  const j = await post(`${base}/chat/completions`, { authorization: `Bearer ${key.api_key}`, ...extra },
    { model, temperature: 0.2, max_tokens: 900, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
  return j.choices?.[0]?.message?.content || '';
}

// errors that mean "try the next key" and put this key on a cooldown
function cooldownFor(e) {
  if (e.status === 429 || e.status === 402 || /quota|rate|credit|billing|exceed/i.test(e.message)) return 15 * 60000;
  if (e.status === 401 || e.status === 403) return 6 * 3600000;
  if (!e.status || e.status >= 500 || /timeout|ECONN|ENOTFOUND|socket/i.test(e.message)) return 2 * 60000;
  return 0;
}

function createAI(db) {
  const now = () => Date.now();
  const rows = () => db.prepare('SELECT * FROM ai_keys ORDER BY priority, id').all();
  const mask = k => ({ id: k.id, provider: k.provider, providerLabel: PROVIDERS[k.provider]?.label || k.provider, label: k.label || '',
    last4: String(k.api_key || '').slice(-4), model: k.model || '', defaultModel: PROVIDERS[k.provider]?.model || '', baseUrl: k.base_url || '',
    priority: k.priority, enabled: !!k.enabled, lastError: k.last_error || null, lastOkAt: k.last_ok_at || null,
    coolingUntil: k.fail_until && k.fail_until > now() ? k.fail_until : null });

  async function run(system, user, { onlyId } = {}) {
    const list = rows().filter(k => k.enabled && (onlyId ? k.id === onlyId : true));
    if (!list.length) throw Object.assign(new Error(onlyId ? 'המפתח לא נמצא או כבוי' : 'לא הוגדר אף מפתח AI. הוסף מפתח בהגדרות ← AI'), { status: 400 });
    const ready = onlyId ? list : list.filter(k => !k.fail_until || k.fail_until < now());
    const order = ready.length ? ready : list; // everyone cooling down: still try, best effort
    const errors = [];
    for (const k of order) {
      try {
        const text = await callOne(k, system, user);
        db.prepare('UPDATE ai_keys SET last_ok_at=?, last_error=NULL, fail_until=NULL WHERE id=?').run(now(), k.id);
        return { text, used: { id: k.id, provider: k.provider, label: PROVIDERS[k.provider]?.label, model: k.model || PROVIDERS[k.provider]?.model } };
      } catch (e) {
        const cd = cooldownFor(e);
        db.prepare('UPDATE ai_keys SET last_error=?, fail_until=? WHERE id=?').run(e.message.slice(0, 200), cd ? now() + cd : null, k.id);
        errors.push(`${PROVIDERS[k.provider]?.label || k.provider}: ${e.message}`);
      }
    }
    throw Object.assign(new Error('כל הספקים נכשלו — ' + errors.join(' | ')), { status: 502 });
  }

  return {
    PROVIDERS, run, list: () => rows().map(mask),
    add({ provider, apiKey, label, model, baseUrl }) {
      if (!PROVIDERS[provider]) throw Object.assign(new Error('ספק לא מוכר'), { status: 400 });
      apiKey = String(apiKey || '').trim();
      if (apiKey.length < 8 || /\s/.test(apiKey)) throw Object.assign(new Error('מפתח לא תקין'), { status: 400 });
      if (provider === 'custom' && (!/^https:\/\//.test(baseUrl || '') || !model)) throw Object.assign(new Error('לספק מותאם צריך כתובת https ומודל'), { status: 400 });
      const pr = (db.prepare('SELECT MAX(priority) m FROM ai_keys').get().m ?? 0) + 1;
      const info = db.prepare('INSERT INTO ai_keys(provider,label,api_key,model,base_url,priority,enabled,created_at) VALUES(?,?,?,?,?,?,1,?)')
        .run(provider, String(label || '').slice(0, 40), apiKey, String(model || '').trim().slice(0, 120) || null, baseUrl || null, pr, now());
      return mask(db.prepare('SELECT * FROM ai_keys WHERE id=?').get(Number(info.lastInsertRowid)));
    },
    update(id, b) {
      const k = db.prepare('SELECT * FROM ai_keys WHERE id=?').get(id); if (!k) throw Object.assign(new Error('לא נמצא'), { status: 404 });
      if (typeof b.enabled === 'boolean') db.prepare('UPDATE ai_keys SET enabled=?, fail_until=NULL WHERE id=?').run(b.enabled ? 1 : 0, id);
      if (typeof b.model === 'string') db.prepare('UPDATE ai_keys SET model=? WHERE id=?').run(b.model.trim().slice(0, 120) || null, id);
      if (typeof b.label === 'string') db.prepare('UPDATE ai_keys SET label=? WHERE id=?').run(b.label.slice(0, 40), id);
      if (b.move === 'up' || b.move === 'down') {
        const all = rows(); const i = all.findIndex(x => x.id === id); const j = b.move === 'up' ? i - 1 : i + 1;
        if (all[j]) { [all[i], all[j]] = [all[j], all[i]]; all.forEach((x, n) => db.prepare('UPDATE ai_keys SET priority=? WHERE id=?').run(n + 1, x.id)); }
      }
      return mask(db.prepare('SELECT * FROM ai_keys WHERE id=?').get(id));
    },
    remove(id) { db.prepare('DELETE FROM ai_keys WHERE id=?').run(id); },
    async test(id) {
      const r = await run('Answer with JSON only.', 'Return exactly: {"ok":true}', { onlyId: id });
      return { ok: /"ok"\s*:\s*true/.test(r.text), used: r.used, sample: r.text.slice(0, 80) };
    },
  };
}

// ---------- the completion task ----------
const COMPLETE_SYSTEM = `אתה עוזר שמסדר ספריית קישורי וידאו פרטית. אתה מקבל פרטים שנמשכו מדף של סרטון, ומחזיר הצעה למילוי שדות.
כללים קבועים, בלי יוצא מן הכלל:
1. אסור להמציא אנשים או חברות. שחקן או חברת הפקה נכנסים רק אם השם מופיע במפורש בטקסט שקיבלת. לא בטוח — השאר ריק.
2. אל תנחש לפי ידע כללי מי מופיע בסרטון. אסור לזהות אנשים לפי מראה. מותר רק טקסט כתוב שקיבלת.
3. אם שם דומה מאוד לשם שכבר קיים ברשימות הקיימות (איות אחר, רווחים, אותיות גדולות) — השתמש בדיוק בשם הקיים.
4. קטגוריה: עדיף אחת מהקטגוריות הקיימות אם מתאימה. אחרת שם קצר וכללי (מילה עד שתיים) בעברית.
5. כותרת: נקייה וקצרה (עד 90 תווים), בלי שם האתר, בלי האשטגים, בלי אימוג'ים, בלי "Video by". שמור על שפת המקור.
6. תגיות: עד 6, קצרות, בלי #. הערה: משפט אחד בעברית שמתאר את התוכן, או ריק.
7. החזר JSON בלבד, בלי טקסט נוסף, במבנה:
{"title":"","category":"","actors":[],"studio":"","tags":[],"notes":""}`;

function buildCompletePrompt(info, lists) {
  const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const lines = [
    `קישור: ${info.url || ''}`, `אתר/פלטפורמה: ${clip(info.siteName || info.source, 60)}`,
    `כותרת שנמשכה: ${clip(info.title, 300)}`, `יוצר/ערוץ: ${clip(info.author, 120)}`,
    `תיאור: ${clip(info.description, 1500)}`, `מילות מפתח מהדף: ${clip((info.keywords || []).join(', '), 400)}`,
    info.publishedAt ? `תאריך פרסום: ${info.publishedAt}` : '', info.duration ? `אורך: ${Math.round(info.duration)} שניות` : '',
    '', 'מה המשתמש כבר מילא (אל תשנה שדה שמולא, רק הצע לריקים; כותרת אפשר לשפר):', JSON.stringify(info.current || {}),
    '', `קטגוריות קיימות: ${lists.categories.slice(0, 60).join(', ') || '(אין)'}`,
    `שחקנים קיימים: ${lists.actors.slice(0, 200).join(', ') || '(אין)'}`,
    `חברות הפקה קיימות: ${lists.studios.slice(0, 120).join(', ') || '(אין)'}`,
  ];
  return lines.filter(l => l !== null).join('\n');
}

function parseJsonLoose(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('הספק לא החזיר JSON');
  return JSON.parse(t.slice(a, b + 1));
}

// Enforce the no-invention rule in code too: a person/company must appear in the source text or already exist in the library.
function sanitizeSuggestion(raw, info, lists) {
  const src = [info.title, info.description, info.author, info.siteName, ...(info.keywords || [])].join(' \n ').toLowerCase();
  const norm = s => String(s || '').toLowerCase().replace(/[\s._-]+/g, '');
  const srcN = norm(src);
  const known = (name, list) => list.find(x => norm(x) === norm(name));
  const allowed = (name, list) => known(name, list) || (norm(name).length >= 2 && srcN.includes(norm(name)) ? String(name).trim() : null);
  const str = (v, n) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '';
  const actors = [...new Set((Array.isArray(raw.actors) ? raw.actors : []).map(a => allowed(str(a, 60), lists.actors)).filter(Boolean))].slice(0, 12);
  const studioRaw = str(raw.studio, 80);
  const studio = studioRaw ? allowed(studioRaw, lists.studios) || '' : '';
  const catRaw = str(raw.category, 60);
  const category = catRaw ? (known(catRaw, lists.categories) || catRaw) : '';
  const tags = [...new Set((Array.isArray(raw.tags) ? raw.tags : []).map(t => str(t, 30).replace(/^#/, '')).filter(Boolean))].slice(0, 6);
  return { title: str(raw.title, 140), category, actors, studio, tags, notes: str(raw.notes, 300),
    dropped: { actors: (raw.actors || []).length - actors.length, studio: studioRaw && !studio ? 1 : 0 } };
}

module.exports = { createAI, PROVIDERS, COMPLETE_SYSTEM, buildCompletePrompt, parseJsonLoose, sanitizeSuggestion, cooldownFor };

// ---------- free search: natural language -> real filters ----------
const SEARCH_SYSTEM = `אתה מתרגם בקשת חיפוש חופשית (בעברית או באנגלית) לסינון של ספריית סרטונים. החזר JSON בלבד:
{"text":"","source":"","category":"","actor":"","studio":"","tags":[],"fav":false,"unwatched":false,"watched":false,"minDuration":0,"maxDuration":0,"sort":"new","explain":""}
כללים: השתמש רק בערכים שמופיעים ברשימות שתקבל (מקורות, קטגוריות, שחקנים, חברות הפקה, תגיות). אם אין התאמה — השאר ריק.
"קצר" = maxDuration 300 שניות. "ארוך" = minDuration 1200. "שלא ראיתי"/"חדש לי" = unwatched true. "שאהבתי"/"מועדפים" = fav true.
sort: new | old | title | random. text = מילות חיפוש חופשיות שנשארו (קצר). explain = משפט קצר בעברית שמסביר מה סיננת.`;
const SOURCES = ['youtube', 'x', 'instagram', 'tiktok', 'vimeo', 'facebook', 'web'];
const normName = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f\u0591-\u05c7]/g, '')
  .replace(/ך/g, 'כ').replace(/ם/g, 'מ').replace(/ן/g, 'נ').replace(/ף/g, 'פ').replace(/ץ/g, 'צ').replace(/[^\p{L}\p{N}]+/gu, '');
function pick(val, list) { const n = normName(val); return n ? list.find(x => normName(x) === n) || '' : ''; }
function sanitizeSearch(raw, lists) {
  const num = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  return {
    text: typeof raw.text === 'string' ? raw.text.trim().slice(0, 80) : '',
    source: SOURCES.includes(raw.source) ? raw.source : '',
    category: pick(raw.category, lists.categories), actor: pick(raw.actor, lists.actors), studio: pick(raw.studio, lists.studios),
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map(t => pick(t, lists.tags || [])).filter(Boolean).slice(0, 5),
    fav: raw.fav === true, unwatched: raw.unwatched === true, watched: raw.watched === true && raw.unwatched !== true,
    minDuration: num(raw.minDuration), maxDuration: num(raw.maxDuration),
    sort: ['new', 'old', 'title', 'random'].includes(raw.sort) ? raw.sort : 'new',
    explain: typeof raw.explain === 'string' ? raw.explain.slice(0, 160) : '',
  };
}
function buildSearchPrompt(q, lists) {
  return [`בקשה: ${String(q).slice(0, 300)}`, `מקורות: ${SOURCES.join(', ')}`,
    `קטגוריות: ${lists.categories.join(', ') || '(אין)'}`, `שחקנים: ${lists.actors.slice(0, 300).join(', ') || '(אין)'}`,
    `חברות הפקה: ${lists.studios.slice(0, 150).join(', ') || '(אין)'}`, `תגיות: ${(lists.tags || []).slice(0, 150).join(', ') || '(אין)'}`].join('\n');
}

// ---------- chat about the library ----------
const CHAT_SYSTEM = `אתה עוזר אישי שעונה על שאלות על ספריית סרטונים פרטית. ענה בעברית, קצר וברור.
ענה רק לפי הנתונים שתקבל בהודעה. אם אין מידע — אמור שאין. אל תמציא סרטונים, אנשים או מספרים.
כשאתה ממליץ על סרטונים, ציין את הכותרת המדויקת ואת המספר שלהם בסוגריים מרובעים, למשל [#12].`;
function buildLibraryContext(rows, meta) {
  const line = r => [`#${r.id}`, (r.title || '').slice(0, 80), r.category, (r.actors || []).join('/'), r.studio, r.source,
    r.favorite ? 'מועדף' : '', r.watched ? 'נצפה' : 'לא נצפה', r.duration ? Math.round(r.duration / 60) + 'ד׳' : '', new Date(r.createdAt).toISOString().slice(0, 10)].filter(Boolean).join(' | ');
  return [`סה״כ ${meta.total} סרטונים.`,
    `לפי מקור: ${meta.sources.map(s => `${s.source} ${s.n}`).join(', ')}`,
    `קטגוריות: ${meta.categories.map(c => `${c.category} ${c.n}`).join(', ') || '—'}`,
    `שחקנים מובילים: ${(meta.actors || []).slice(0, 40).map(a => `${a.actor} ${a.n}`).join(', ') || '—'}`,
    `חברות הפקה: ${(meta.studios || []).slice(0, 40).map(a => `${a.studio} ${a.n}`).join(', ') || '—'}`,
    '', 'רשימת הסרטונים (החדשים קודם):', ...rows.slice(0, 300).map(line)].join('\n');
}

// ---------- duplicate names in lists ----------
const DEDUPE_SYSTEM = `קיבלת רשימת שמות מתוך ספרייה (שחקנים או חברות הפקה). מצא שמות שהם בבירור אותו אדם/חברה באיות שונה:
אותיות גדולות/קטנות, רווחים, שגיאת הקלדה, תעתיק עברית↔אנגלית. אל תאחד אנשים שונים עם שם דומה. לא בטוח — אל תאחד.
החזר JSON בלבד: {"groups":[{"keep":"השם הנכון מתוך הרשימה","names":["כל האיותים כולל keep"]}]}`;
function heuristicGroups(counts) { // counts: [[name, n], ...]
  const by = new Map();
  for (const [name, n] of counts) { const k = normName(name); if (!k) continue; if (!by.has(k)) by.set(k, []); by.get(k).push([name, n]); }
  return [...by.values()].filter(g => g.length > 1).map(g => { g.sort((a, b) => b[1] - a[1]); return { keep: g[0][0], names: g.map(x => x[0]), source: 'spelling' }; });
}
function sanitizeGroups(raw, names) {
  const set = new Set(names); const used = new Set(); const out = [];
  for (const g of (Array.isArray(raw?.groups) ? raw.groups : [])) {
    const ns = [...new Set((g.names || []).filter(x => set.has(x) && !used.has(x)))];
    if (ns.length < 2) continue;
    const keep = ns.includes(g.keep) ? g.keep : ns[0];
    ns.forEach(x => used.add(x)); out.push({ keep, names: ns, source: 'ai' });
  }
  return out;
}

Object.assign(module.exports, { SEARCH_SYSTEM, sanitizeSearch, buildSearchPrompt, CHAT_SYSTEM, buildLibraryContext, DEDUPE_SYSTEM, heuristicGroups, sanitizeGroups, normName });
