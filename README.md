# VYBORA: AI Social & Confidence Wingman

*Don't panic. Consult the charts.* 😂

An adults-only, mobile-first installable web app (PWA) with a Cloudflare Worker backend and OpenRouter as the AI gateway.

An independent digital product conceived and developed by Lindokuhle Mabika under PixelProTech Solutions. https://pixelprotech.co.za

![VYBORA on a phone](screenshot-phone.png)

## What's inside

| Module | What it does |
|---|---|
| Text Charts | Reply options in up to 4 of 8 tones, with emoji variants and copy buttons |
| Her Reply | Tone, humour, interest and openness, labelled Clear / Possible / Insufficient, plus 3 replies |
| Digital Dating | Platform-aware advice on pasted or described chats |
| Real-Life Coach | Preparation for 7 scenarios, a practice simulation and feedback |
| Bedroom Confidence | Built-in education guides, AI questions and trusted links |
| Date Intelligence | Budget date planning, messages, saved checklist |
| Emoji Intelligence | Suggestions, tone, combos, variations, misread warnings |
| Settings | Install, opt-in local history, delete data, privacy, about |
| Admin (`/admin`) | Models, limits, toggles, banner, maintenance, connection test, usage and error logs |

Everything lives in **one flat folder**. There is no build step.

## Run locally

Needs Node 22 or newer.

```bash
npm install
cp .dev.vars.example .dev.vars     # then put your real values in .dev.vars
npm run dev                        # http://localhost:8787
npm test                           # uses a stubbed AI; costs nothing
```

## Deploy to Cloudflare

```bash
npx wrangler login
npm run deploy
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put ADMIN_TOKEN      # 24+ random characters
npx wrangler secret put HASH_SALT        # any other random string
```

Never put the key in `wrangler.jsonc` or any committed file. Set a spending limit on the key in OpenRouter.

### Database (recommended before going public)

```bash
npx wrangler d1 create vybora
```

Add the printed `database_id` to the commented `d1_databases` line in `wrangler.jsonc` (add the comma), then `npm run deploy`. Tables create themselves.

| | Without D1 | With D1 |
|---|---|---|
| AI modules | work | work |
| Daily limits | best-effort, reset often, **not a cost ceiling** | counted reliably |
| Admin settings | read-only | editable |
| Statistics and error log | none | kept 30 days |

## Configuration

Variables go in `wrangler.jsonc` under `vars`. Values saved in the admin panel override them.

| Variable | Default |
|---|---|
| `AI_MODEL` | `anthropic/claude-haiku-5.5` |
| `AI_FALLBACK_MODEL` | `google/gemini-3.1-flash-lite` |
| `AI_MAX_TOKENS` | `1400` |
| `AI_TEMPERATURE` | `0.8` |
| `AI_TIMEOUT_MS` | `30000` |
| `AI_DATA_COLLECTION` | `deny` |
| `LIMIT_PER_MINUTE` | `8` |
| `LIMIT_DAILY_PER_VISITOR` | `25` |
| `LIMIT_DAILY_GLOBAL` | `500` |
| `LIMIT_INPUT_CHARS` | `6000` |
| `ANNOUNCEMENT`, `MAINTENANCE` | empty, `false` |
| `APP_URL` | sent to OpenRouter as the referrer |

Check that the model IDs are still listed at https://openrouter.ai/models. If a model returns errors, change it in `/admin`. With `deny`, some models have no eligible provider.

Keep `OPENROUTER_BASE_URL` unset in production. It exists only to point local testing at a stub, and your key is sent to whatever it names.

## Android

**Install as a PWA:** open the deployed site in Chrome, then *Install app*. You get a home-screen icon, full-screen window, app shortcuts, offline guides and an entry in the Android share sheet (shared text opens in Her Reply).

**Package for Google Play (optional):**

1. Deploy to your final domain.
2. Generate a Trusted Web Activity package with https://www.pwabuilder.com or Bubblewrap.
3. Set the variables `ANDROID_PACKAGE` (for example `za.co.pixelprotech.vybora`) and `ANDROID_SHA256` (signing certificate fingerprints, comma separated). The Worker then serves `/.well-known/assetlinks.json`. With Play App Signing, include Play's fingerprint.
4. Read Google Play's current policies on sexual content, AI-generated content and age rating before submitting. Bedroom Confidence may affect review.

## Privacy and safety

- No conversation text is stored on the server. History is off by default and stays on the device.
- Text is sent to OpenRouter and the model provider to produce answers. Cloudflare and OpenRouter apply their own terms and logging settings.
- The 18+ gate is self-declaration, **not age verification**. A narrow text filter and the AI instructions are extra backstops, not guarantees.
- Bedroom Confidence is education, not diagnosis or treatment. Have a qualified clinician review its wording before a public launch.
- Have the privacy text checked against the laws that apply to you (for example POPIA).

## Not built yet

User accounts, payments and paid plans, voice practice, personalised coaching profiles. There are no payment buttons. A future paid tier would plug into the limit checks in `handleAi` (`worker.js`).

## Files

| File | Role |
|---|---|
| `worker.js` | Routing, limits, public file allow-list |
| `ai.js`, `prompts.js` | OpenRouter calls and per-module instructions |
| `guard.js`, `config.js`, `store.js`, `admin-api.js` | Validation, settings, storage, admin API |
| `index.html`, `app.css`, `app.js`, `content.js` | The app |
| `admin.html`, `admin.js` | Admin panel |
| `manifest.webmanifest`, `service-worker.js`, icons | PWA |
| `test.mjs` | Automated tests |

When you change app files, bump `VERSION` in `service-worker.js`. When you add a public file, add it to `.assetsignore`, `PUBLIC` in `worker.js` and, if needed offline, the service worker list.

Upload tip: files starting with a dot (`.assetsignore`, `.gitignore`, `.dev.vars.example`) must be in the repo too. `git add -A` includes them; drag-and-drop uploads can skip hidden files.
