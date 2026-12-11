# getscript (formerly scriptcheck)

Gets the script of a reel, TikTok or YouTube video, and checks whether AI wrote it: link → yt-dlp
(YouTube: the video's own captions first) → Whisper transcript → Pangram verdict, the last step only on
request at /getscript/. Live at https://www.michael-han.com/getscript/ (transcript first, "Check if AI
wrote it" button), https://www.michael-han.com/scriptcheck/ (the AI check; "Get the script without
checking" skips Pangram, `?just=script`) and `/scriptcheck/api/*` (Worker, still under that path).

This repo is the source (GitHub `michaellhan/getscript`, renamed from scriptcheck on 2026-12-11; folder
`~/projects/ai/getscript`, with a symlink at the old `ai/scriptcheck` so old venv and data paths still
work). It moved out of `~/projects/sites/website` on 2026-11-29 (history kept; each old commit notes its
website hash). `website/scriptcheck/` and `website/getscript/` are only deployed copies of `site/`:
never edit them there, they are overwritten on every deploy. `/getscript/index.html` is built from
`site/index.html` by `scripts/getscript-page.mjs` (title, words, `data-mode="script"`; assets load from
`/scriptcheck/`), so change the page in `site/` only.

## YouTube

- Container `/audio` on a YouTube link: `yt-dlp -J`, then the best caption track as json3 (uploaded
  captions in the video's language, then English, then any; else automatic captions in the spoken
  language, `*-orig`), returned as JSON segments, no Whisper and no length limit. No captions: audio up
  to 30 minutes, which the Worker sends to Whisper in ~10-minute pieces (`mp3Chunks`). The image has
  `deno` (yt-dlp's YouTube player solver).
- YouTube often blocks cloud IPs. When the container answers 403/502/504 for a YouTube link, the
  Worker retries on the Mac mini: `container/server.py` itself, launchd `local.getscript.fetcher`
  (`mini/fetcher.sh`, loopback port 8767, from the mini's clone `~/projects/ai/getscript`, restarts
  itself when repo-sync changes server.py) behind Cloudflare Tunnel `getscript`
  (`local.getscript.tunnel`, `~/.cloudflared/getscript.yml`, hostname getscript-fetch.michael-han.com).
  Requests need the key in the mini's `~/.getscript-fetch-key` = Worker secret `MINI_FETCH_KEY`
  (`MINI_FETCH_URL` = the hostname). Logs: mini `~/Library/Logs/getscript/`. It uses Homebrew's
  yt-dlp and deno there (`brew upgrade yt-dlp` when YouTube breaks it).
- Transcripts keep `segments` ([start, text]) for the page's paragraphs and Timestamps toggle; a job
  result over 100 KB is stored in pieces in the Jobs Durable Object (128 KiB value limit).

## Layout

- `site/` — the page (`index.html`, `app.js`, `style.css`, `samples.json`), plus `site/study/`, the study
  findings page (`/scriptcheck/study/`; its `data.json` is written by `study/build_page.py`, results in
  `study/RESULTS.md`). Uses the site-wide `/ph.js`
  (PostHog) and links home to `/`, both served by the website repo.
- `worker.js`, `wrangler.jsonc` — Cloudflare Worker on the route `www.michael-han.com/scriptcheck/api/*`,
  with KV `RESULTS`, Durable Objects (Fetcher, Budget, Jobs, Accounts, Scans) and Workers AI.
  Scans (`POST /scan`, page `?s=<id>`) list an account's newest videos (TikTok: the container's `/list`;
  Instagram: ScrapeCreators' reels API, secret `SCRAPECREATORS_API_KEY`, ~0.5 cents a listing; falls back to
  Apify's Instagram Reel Scraper, secret `APIFY_TOKEN`, ~13 cents, when that has no key, credit or answer) and check up to 10,
  averaging the verdicts overall and by length.
- `container/` — yt-dlp + ffmpeg container the Worker calls to fetch audio.
- `cli/` — `aicheck` (Whisper on the Mac mini, else local, + Pangram, uses `cli/.venv`) and `study.py` (the
  AI-script study); `remote_whisper.py` + `remote/` = the Mac mini whisper worker.
- `samples/` — `run.py` batch-checks sample accounts (owner token in `.admin_token`), `build.py`
  writes `site/samples.json`.
- `study/` — study inputs and pilot results; `study/data/` (downloaded audio, transcripts) is gitignored.

## Deploy

Commit first, then `scripts/deploy.sh page` (page only), `api` (Worker only) or `all` (default).
- `page` clones only `scriptcheck/` of `michaellhan/michaellhan.github.io` (sparse, blobless), copies
  `site/` in, tags `style.css`/`app.js`/`samples.json` with `?v=<commit>`, and pushes. No need to bump
  `?v=` numbers by hand.
- `api` uses `--containers-rollout=none` unless `container/` changed since the last deploy from this
  Mac (`.deployed-container`); a container change builds the image in a colima VM.
- Container builds: never Docker Desktop (never `open -a Docker`; on 2026-12-11 it stayed open after a
  deploy with swap at 7.1/8 GB, and on 2026-12-10 macOS killed its VM while swap was nearly full).
  `deploy.sh` starts colima itself (`--cpu 2 --memory 2 --vm-type vz --vz-rosetta`; Rosetta because
  Cloudflare runs linux/amd64 images), points `DOCKER_HOST` at `~/.colima/default/docker.sock`, deploys,
  and runs `colima stop` right after (also on failure). It refuses to start the VM with under 1 GB of swap
  free: wait or tell the user, don't force it. Run container deploys as `heavy scripts/deploy.sh api`
  (or `all`) so the build waits for memory.
- Secret `PANGRAM_API_KEY`: `npx wrangler secret put PANGRAM_API_KEY` in this folder.
- Owner mode on the page: type the password into the "Owner" button in the bottom-right corner (checked by
  `POST /owner`), or open the page once with `?admin=<password>` (Worker secret `BYPASS_PASSWORD`, set with
  `npx wrangler secret put BYPASS_PASSWORD`; the `.admin_token` works too) and that browser sends it, skipping the visitor rate limits (`?admin=off` turns it off). `ADMIN_WORDS_PER_DAY` still caps it.
- Secrets for Instagram scans: `npx wrangler secret put SCRAPECREATORS_API_KEY` (tried first) and
  `npx wrangler secret put APIFY_TOKEN` (fallback). With neither, Instagram handles are told to paste reel
  links instead.

## Pangram spend

Pangram bills $0.05 per 100 words. Hard daily caps in wrangler.jsonc: `PANGRAM_WORDS_PER_DAY` (20,000
words, ~$10) for visitors, `ADMIN_WORDS_PER_DAY` (30,000, ~$15) for the owner token (batch runs, admin
scans). A check sends the first 600 words (a script up to 650 is sent whole); for a longer one the page
then sends the rest up to 1,500 words in total (`POST /check` with `rest: true`, merged into one verdict,
cached as `pf:`), unless the first part was already 100% AI or 100% human, where it offers a "Check the
rest too" button instead. So one check costs at most ~$0.75; a 2-minute reel (~300 words) about $0.15.
The rest skips the per-IP check limits but counts against the daily word cap. Scans judge the first part only. `cli/study.py` and `samples/prescreen.py` call Pangram's bulk API
directly (20% cheaper; not capped by these; each has its own `--max-dollars`).
When the API has no credits (402: the page then sends visitors to Pangram's own checker, scans stop with
"paused until its credits renew"), owner checks go through the web dashboard instead, by recording and then scanning:
`aicheck --dash` (or any aicheck that gets a 402) and `study.py check --dash` queue texts in
`cli/dash/queue.json`; `cli/dash.py` + `cli/dash_hook.js` type them into the signed-in dashboard in the
browser pane and store verdicts in `cli/dash/scans.json` (1 web credit per 100 words, separate pool).
A 10-video account scan costs about $1.50-3. On 2026-11-29 sample-hunting scans (`samples/scan.py`,
~38 accounts, 127k words) used about $70 in one morning, before the cap existed: say the cost
before running batches.

## Local preview

`node scripts/serve.mjs` (launch config "scriptcheck", port 8655) serves `site/` at `/scriptcheck/` and
forwards `/scriptcheck/api/*` to the live API, so a check run locally is a real check (costs Pangram
credits and counts against the limits).

## Machine rules

Whisper runs on the Mac mini by default (since 2026-11-29, after this 16 GB MacBook locked up; `study.py
transcribe` had reached 2.6 GB here): `cli/remote_whisper.py` + `cli/remote/` (worker.py, worker.sh,
requirements.txt). `study.py transcribe` opens one ssh session to the mini (`mini-lan`, then `mini` over
Tailscale; user michaelhan) that keeps the model loaded and transcribes each audio file with the same
`aicheck.transcribe_inprocess` code, under the mini's `heavy` queue; `aicheck` does the same per check (no
`heavy` unless `AICHECK_HEAVY=1`). Downloads and the Pangram calls stay here. On the mini: venv
`~/scriptcheck-remote/venv-<hash of cli/remote/requirements.txt>` (built once; keep it in step with
`cli/.venv`'s mlx versions), Homebrew ffmpeg. `AICHECK_REMOTE` picks hosts (default `mini-lan,mini`; `off` =
always here). If no host answers, or the connection drops mid-batch, it transcribes here as before, so then run
`study.py transcribe` under `heavy` (it may still be launched that way; the mini path just leaves the local slot
idle).
