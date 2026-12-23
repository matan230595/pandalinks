'use strict';
// Telegram bot: send a link in Telegram -> it is saved in PandaLinks.
// Long polling (no webhook / no open port). Answers only the one chat paired with a one-time code.
const crypto = require('node:crypto');
const { safeFetch } = require('./safefetch');

const API = () => (process.env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/$/, '');
const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const SRC_HE = { youtube: 'YouTube', x: 'X', instagram: 'Instagram', tiktok: 'TikTok', vimeo: 'Vimeo', facebook: 'Facebook', web: 'אתר' };

function createBot({ getSetting, setSetting, delSetting, saveLink, appUrl, log = console }) {
  let running = false, offset = 0, ctrl = { stop: false }, status = { lastError: null, lastOkAt: null, username: getSetting('tg_username') };

  async function call(token, method, payload, timeout = 15000) {
    const body = payload ? JSON.stringify(payload) : null;
    const r = await safeFetch(`${API()}/bot${token}/${method}`, {
      method: body ? 'POST' : 'GET', body, timeout, maxBytes: 5_000_000,
      headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
    });
    let j; try { j = JSON.parse(r.body.toString('utf8')); } catch { throw Object.assign(new Error(`Telegram HTTP ${r.status}`), { status: r.status }); }
    if (!j.ok) throw Object.assign(new Error(j.description || 'Telegram error'), { status: j.error_code || r.status });
    return j.result;
  }

  const reply = (token, chatId, text, replyTo) => call(token, 'sendMessage', {
    chat_id: chatId, text, disable_web_page_preview: true, ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
  }).catch(e => log.warn('telegram send failed:', e.message));

  function linksIn(msg) {
    const text = msg.text || msg.caption || '';
    const found = new Set((text.match(URL_RE) || []).map(u => u.replace(/[),.!?]+$/, '')));
    for (const e of [...(msg.entities || []), ...(msg.caption_entities || [])]) if (e.type === 'text_link' && e.url) found.add(e.url);
    const tags = [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_]{2,40})/gu)].map(m => m[1]);
    return { urls: [...found].slice(0, 10), tags };
  }

  async function handle(token, msg) {
    const chatId = msg.chat?.id; if (!chatId) return;
    const text = (msg.text || '').trim();
    const linked = getSetting('tg_chat_id');

    const m = text.match(/^\/(?:start|link)(?:@\w+)?\s+(\d{6})$/);
    if (m) {
      const code = getSetting('tg_link_code');
      if (code && crypto.timingSafeEqual(Buffer.from(code), Buffer.from(m[1].padEnd(code.length).slice(0, code.length)))) {
        setSetting('tg_chat_id', String(chatId)); delSetting('tg_link_code');
        return reply(token, chatId, '✅ מחובר! מעכשיו כל קישור שתשלח לכאן יישמר ב-PandaLinks.\n\nטיפ: הוסף #תגית בהודעה והיא תתווסף לקישור.');
      }
      return reply(token, chatId, '❌ קוד שגוי או שכבר נוצל. קוד חדש נמצא בהגדרות האפליקציה.');
    }
    if (String(chatId) !== linked) {
      return reply(token, chatId, '🔒 זה בוט פרטי. כדי לחבר: באפליקציה ← ⚙ הגדרות ← בוט טלגרם ← שלח לכאן את הפקודה שמופיעה שם.');
    }
    if (/^\/start\b|^\/help\b/.test(text)) return reply(token, chatId, 'שלח לי קישור לסרטון (X, אינסטגרם, יוטיוב, טיקטוק או כל אתר) ואשמור אותו בספרייה.\nאפשר להוסיף #תגיות באותה הודעה.');

    const { urls, tags } = linksIn(msg);
    if (!urls.length) return reply(token, chatId, 'לא מצאתי קישור בהודעה 🤔', msg.message_id);
    for (const url of urls) {
      try {
        const r = await saveLink({ url, tags });
        const row = r.duplicate || r.row;
        const src = SRC_HE[row.source] || row.source;
        const player = row.embed_type === 'video' ? '▶ ינוגן בתוך האפליקציה' : row.embed_type === 'iframe' ? '▶ נגן של ' + src : '🔗 קישור בלבד';
        await reply(token, chatId, r.duplicate
          ? `↩️ כבר שמור: ${row.title}\n${appUrl()}`
          : `✅ נשמר (${src})\n${row.title}${row.author ? '\n👤 ' + row.author : ''}${tags.length ? '\n🏷 ' + tags.join(', ') : ''}\n${player}${r.meta?.status === 'partial' ? '\n⚠️ חלק מהפרטים לא נמשכו — אפשר להשלים באפליקציה' : ''}`, msg.message_id);
      } catch (e) {
        await reply(token, chatId, `❌ לא נשמר: ${e.message}`, msg.message_id);
      }
    }
  }

  async function loop(myCtrl) {
    let backoff = 2000;
    while (!myCtrl.stop) {
      const token = getSetting('tg_token');
      if (!token) break;
      try {
        const updates = await call(token, `getUpdates?timeout=50&offset=${offset}&allowed_updates=${encodeURIComponent('["message"]')}`, null, 65000);
        status.lastOkAt = Date.now(); status.lastError = null; backoff = 2000;
        for (const u of updates) {
          offset = Math.max(offset, u.update_id + 1);
          if (u.message) await handle(token, u.message).catch(e => log.warn('telegram handle:', e.message));
        }
      } catch (e) {
        status.lastError = e.message;
        if (e.status === 401 || e.status === 404) { log.warn('telegram: token rejected, bot stopped'); break; }
        if (e.status === 409) log.warn('telegram: another program is reading this bot (409)');
        await new Promise(r => setTimeout(r, backoff)); backoff = Math.min(backoff * 2, 60000);
      }
    }
    if (myCtrl === ctrl) running = false;
  }

  return {
    start() { if (running || !getSetting('tg_token')) return; running = true; ctrl = { stop: false }; loop(ctrl); },
    stop() { ctrl.stop = true; running = false; },
    async configure(token) {
      token = String(token || '').trim();
      if (!/^\d{5,15}:[\w-]{30,60}$/.test(token)) throw Object.assign(new Error('הטוקן לא בפורמט של BotFather'), { status: 400 });
      let me;
      try { me = await call(token, 'getMe'); } catch (e) { throw Object.assign(new Error('טלגרם דחה את הטוקן: ' + e.message), { status: 400 }); }
      try { await call(token, 'deleteWebhook'); } catch { /* fine */ }
      this.stop();
      setSetting('tg_token', token); setSetting('tg_username', me.username || '');
      delSetting('tg_chat_id');
      setSetting('tg_link_code', String(crypto.randomInt(100000, 1000000)));
      status = { lastError: null, lastOkAt: null, username: me.username };
      offset = 0; this.start();
      return this.info();
    },
    newCode() { const c = String(crypto.randomInt(100000, 1000000)); setSetting('tg_link_code', c); return c; },
    remove() { this.stop(); for (const k of ['tg_token', 'tg_username', 'tg_chat_id', 'tg_link_code']) delSetting(k); status = { lastError: null }; },
    info() {
      const username = getSetting('tg_username');
      return { configured: !!getSetting('tg_token'), username, linked: !!getSetting('tg_chat_id'), code: getSetting('tg_chat_id') ? null : getSetting('tg_link_code'),
        running, lastError: status.lastError, lastOkAt: status.lastOkAt };
    },
  };
}

module.exports = { createBot };
