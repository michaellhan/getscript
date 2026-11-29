# scriptcheck

Checks whether a reel or TikTok script was written by AI: link → yt-dlp audio → Whisper transcript →
Pangram verdict. Live at https://www.michael-han.com/scriptcheck/ (page) and `/scriptcheck/api/*` (Worker).

This repo is the source. It moved out of `~/projects/website` on 2026-11-29 (history kept; each old
commit notes its website hash). `website/scriptcheck/` is now only the deployed copy of `site/`:
never edit it there, it is overwritten on every deploy.

## Layout

- `site/` — the page (`index.html`, `app.js`, `style.css`, `samples.json`). Uses the site-wide `/ph.js`
  (PostHog) and links home to `/`, both served by the website repo.
- `worker.js`, `wrangler.jsonc` — Cloudflare Worker on the route `www.michael-han.com/scriptcheck/api/*`,
  with KV `RESULTS`, Durable Objects (Fetcher, Budget, Jobs, Accounts, Scans) and Workers AI.
  Scans (`POST /scan`, page `?s=<id>`) list an account's newest videos (TikTok: the container's `/list`;
  Instagram: Apify's Instagram Reel Scraper, secret `APIFY_TOKEN`, ~5 cents a scan) and check up to 10,
  averaging the verdicts overall and by length.
- `container/` — yt-dlp + ffmpeg container the Worker calls to fetch audio.
- `cli/` — `aicheck` (local Whisper + Pangram, uses `cli/.venv`) and `study.py` (the AI-script study).
- `samples/` — `run.py` batch-checks sample accounts (owner token in `.admin_token`), `build.py`
  writes `site/samples.json`.
- `study/` — study inputs and pilot results; `study/data/` (downloaded audio, transcripts) is gitignored.

## Deploy

Commit first, then `scripts/deploy.sh page` (page only), `api` (Worker only) or `all` (default).
- `page` clones only `scriptcheck/` of `michaellhan/michaellhan.github.io` (sparse, blobless), copies
  `site/` in, tags `style.css`/`app.js`/`samples.json` with `?v=<commit>`, and pushes. No need to bump
  `?v=` numbers by hand.
- `api` uses `--containers-rollout=none` unless `container/` changed since the last deploy from this
  Mac (`.deployed-container`); a container change needs Docker running.
- Secret `PANGRAM_API_KEY`: `npx wrangler secret put PANGRAM_API_KEY` in this folder.
- Secret `APIFY_TOKEN` (Instagram scans): `npx wrangler secret put APIFY_TOKEN`. Without it, Instagram
  handles are told to paste reel links instead.

## Local preview

`node scripts/serve.mjs` (launch config "scriptcheck", port 8655) serves `site/` at `/scriptcheck/` and
forwards `/scriptcheck/api/*` to the live API, so a check run locally is a real check (costs Pangram
credits and counts against the limits).

## Machine rules

Whisper transcription and `study.py transcribe` are memory-heavy: run them under `heavy`.
