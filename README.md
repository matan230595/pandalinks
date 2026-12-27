# PandaVideosLinks (PandaLinks)

**English** | [עברית](README.he.md)

ספרייה פרטית לניהול קישורי סרטונים — X, אינסטגרם, יוטיוב, טיקטוק, Vimeo, פייסבוק וכל אתר.
Hebrew RTL, mobile-first, black/red neon UI. Runs at `p-links.panda-il.com`.

## New in 1.5
"Private screening room" design layer: bundled Karantina (display) + Assistant (text) fonts, film grain, pointer projector light, 3D card tilt with glare, thumbnail→player FLIP morph, ambilight from the thumbnail, iris unlock, 3D poster reel in Tonight, scroll-driven 3D feed transitions, spark micro-interactions, frosted top bar. Everything respects prefers-reduced-motion. Asset URLs are version-stamped so releases load without a hard refresh.

## New in 1.4
Home rails (continue / new / favorites), mobile bottom navigation, quick-add from clipboard (＋), feed gestures (double-tap ★, sideways swipe = watched+next, hold = 2×, tap = pause), swipe-card cleanup mode with confirm-before-delete, richer cards (category stripe, tinted source badge, "new" ribbon), 3-second silent preview on hover / long-press (direct video files), designed empty states, motion + loading skeleton, colour themes (red / purple night / minimal gray).

## New in 1.3
Tabs (videos / collections / tonight-by-mood / lists), AI free-text search → real filters, chat about the library, duplicate-name finder (heuristic + AI) with library-wide rename/merge, resume playback, download-to-device (streamed, never written to server disk), thumbnails blurred by default (hover / long-press reveal), panic (double-tap logo, Esc×2, opt-in shake → lock or lock+Google with history replaced), tab disguise, lock on leaving the app, opt-in offline copy wiped on every lock.

## Stack
- Node.js ≥ 22.13, **zero npm dependencies** (built-in `node:sqlite`, `node:http`)
- SQLite at `$DATA_DIR/app.db`, local thumbnail cache at `$DATA_DIR/thumbs/`
- Vanilla JS frontend in `public/` (PWA + Android share target)
- Full-screen vertical feed (swipe, one video per screen) over the current filtered list
- AI completion (title, category, actors, studio, tags, note) across 10 providers with key priority, automatic failover and cooldown; keys stay server-side (last 4 shown); no-invention rule enforced in code
- Extracts keywords + publish date (meta tags, JSON-LD, X, Instagram)
- Actors + production company fields with filters; Telegram bot for saving links from any app
- Login: password, passkeys (Face ID etc.), or a 3×3 pattern; brute-force lockout (8 tries / 15 min)

## Layout
| Path | Purpose |
|---|---|
| `server.js` | HTTP server, API, auth, static files |
| `lib/unfurl.js` | Link detection + metadata/embed per platform (X uses 4 fallback sources) |
| `lib/safefetch.js` | SSRF-safe fetcher (blocks private IPs at connect time) |
| `lib/db.js`, `lib/auth.js` | SQLite schema, scrypt passwords |
| `lib/webauthn.js` | Passkeys (Face ID / Touch ID / fingerprint / Windows Hello), dependency-free |
| `lib/ai.js` | AI providers (OpenAI-compatible, Anthropic, Gemini formats), failover, completion prompt + sanitizer |
| `lib/telegram.js` | Telegram bot: long polling (no open port), one-time pairing code, saves links + #tags |
| `lib/ytdlp.js` | Optional engine: uses yt-dlp at `/opt/pandalinks/bin/yt-dlp` if present |
| `set-password.js` | Set/reset the login password from the server shell |
| `diag.js` | `node diag.js <url>` — shows what the server gets for a link |
| `test/` | `npm test` — 56 tests (API, security, passkeys, pattern, Telegram bot, AI providers/failover, X + Instagram parsing) |

## Server (HestiaCP VPS)
- App: `/opt/pandalinks/app` · Data: `/opt/pandalinks/data` · Backups: `/opt/pandalinks/backups` (nightly 03:30, 14 days)
- Service: `systemctl status pandalinks` (port 3201, bound to 127.0.0.1, nginx proxy via Hestia template `pandalinks`)
- Deploy/update: `bash pandalinks-deploy-vX.Y.Z.sh` (keeps 3 previous versions, auto-rollback)
- Reset password: `bash pandalinks-deploy-vX.Y.Z.sh --password`
- Diagnose a link: `bash pandalinks-deploy-vX.Y.Z.sh --test "<url>"`

## Run locally
```
DATA_DIR=./data PORT=3201 node server.js
npm test
```
