// scriptcheck API, served at www.michael-han.com/scriptcheck/api/*
//
//   POST /scriptcheck/api/transcribe {url}   reel/TikTok link -> {status: done|working|error, job, ...}
//   POST /scriptcheck/api/upload    <file>   video/audio file -> {text, words}
//   POST /scriptcheck/api/check     {text, ref?, rest?} -> Pangram verdict + saved check id (needs PANGRAM_API_KEY);
//                                    the first 600 words, or with rest: the rest (to 1,500) merged into one verdict
//   GET  /scriptcheck/api/result/<id>         -> a saved check (what ?r=<id> share links open)
//   GET  /scriptcheck/api/job/<id>            -> progress of a link check started by /transcribe
//   GET  /scriptcheck/api/account/<platform>/<id> -> every checked reel by one account, with totals
//   POST /scriptcheck/api/scan      {input, min?, sort?} -> scan 10 of an account's videos: by default the
//                                    most viewed of its last 50 that are 30s+ (sort "new" = newest first);
//                                    TikTok/Instagram @handle or profile link, or several pasted reel links
//   GET  /scriptcheck/api/scan/<id>              -> a scan's progress and report (what ?s=<id> opens)
//   POST /scriptcheck/api/admin/usage (x-admin-token) -> paid Pangram calls and words per UTC day
//   POST /scriptcheck/api/admin/list?platform=&u= (x-admin-token) -> an account's listing, as scans see it
//
// Everything is kept in KV (RESULTS) with no expiry: transcripts by post (t:), verdicts by text
// hash (p:, so the same words never cost a second Pangram call), saved checks (r:) and share links
// resolved to their post (l:). A link to a post already judged answers with transcript and verdict
// at once, without downloading or asking Pangram again.
//
// Links are downloaded by yt-dlp in a Cloudflare Container (Fetcher), turned into 16 kHz mono MP3,
// then transcribed by Workers AI Whisper. Pangram is paid per word, so checks are rate-limited per
// IP and capped per day for everyone together (Budget Durable Object), and results are cached.
import { Container, getContainer } from "@cloudflare/containers";
import { DurableObject } from "cloudflare:workers";

export class Fetcher extends Container {
  defaultPort = 8080;
  sleepAfter = "5m";
}

// Counts uses per IP per hour and Pangram checks per UTC day, in one place for the whole site.
export class Budget extends DurableObject {
  async fetch(request) {
    const body = await request.json();
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    // Paid Pangram calls and their words per UTC day, kept for good (a few bytes a day), so
    // michael-han.com/usage can show what Pangram costs. Admin batch runs count here too.
    // Asked before every paid call: refuses once the day's words would pass `cap` (everyone, admin too).
    if (body.op === "pangram") {
      const [c = 0, w = 0] = [await this.ctx.storage.get(`pc:${day}`), await this.ctx.storage.get(`pw:${day}`)];
      const words = Number(body.words) || 0;
      // Separate caps for the owner's batch runs ("admin") and everyone else, so neither drains the other.
      const bucket = `pw${body.who === "admin" ? "a" : "p"}:${day}`;
      const b = (await this.ctx.storage.get(bucket)) || 0;
      if (body.cap && b + words > body.cap) return Response.json({ ok: false, why: "day" });
      await this.ctx.storage.put({ [`pc:${day}`]: c + 1, [`pw:${day}`]: w + words, [bucket]: b + words });
      return Response.json({ ok: true });
    }
    if (body.op === "report") {
      const out = {};
      for (const prefix of ["pc:", "pw:", "d:check:"]) {
        for (const [k, v] of await this.ctx.storage.list({ prefix })) {
          const [kind, d] = prefix === "d:check:" ? ["visitorChecks", k.slice(8)] : [prefix === "pc:" ? "calls" : "words", k.slice(3)];
          (out[d] ||= {})[kind] = v;
        }
      }
      return Response.json(out);
    }
    const { ip, kind, perHour, perDay } = body;
    const hourKey = `h:${kind}:${ip}:${Math.floor(now / 3600e3)}`;
    const dayKey = `d:${kind}:${new Date(now).toISOString().slice(0, 10)}`;
    const [h = 0, d = 0] = [await this.ctx.storage.get(hourKey), await this.ctx.storage.get(dayKey)];
    if (h >= perHour) return Response.json({ ok: false, why: "hour" });
    if (perDay && d >= perDay) return Response.json({ ok: false, why: "day" });
    await this.ctx.storage.put(hourKey, h + 1);
    if (perDay) await this.ctx.storage.put(dayKey, d + 1);
    // Drop counters older than two days so storage stays tiny.
    if (Math.random() < 0.02) {
      const old = await this.ctx.storage.list({ prefix: "h:" });
      const cut = Math.floor(now / 3600e3) - 48;
      for (const k of old.keys()) if (Number(k.split(":").pop()) < cut) await this.ctx.storage.delete(k);
    }
    return Response.json({ ok: true });
  }
}

const WHISPER = "@cf/openai/whisper-large-v3-turbo";
const WHISPER_FALLBACK = "@cf/openai/whisper";
const PANGRAM = "https://text.external-api.pangram.com";
const MAX_WORDS = 600;         // the first part sent to Pangram (paid per word)
const HEAD_SLACK = 50;         // a script up to 650 words is sent whole instead of leaving a tiny rest
const MAX_CHECK_WORDS = 1500;  // a whole check at most (first part + the rest, ~$0.75); longer scripts are cut

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
const oops = (status, error, message) => json({ error, message }, status);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/scriptcheck\/api/, "");
    if (request.method === "GET" && path === "/health") {
      return json({ ok: true, pangram: Boolean(env.PANGRAM_API_KEY), instagram: igListing(env) });
    }
    if (request.method === "GET" && path.startsWith("/result/")) return getResult(env, path.slice(8));
    if (request.method === "GET" && path.startsWith("/account/")) return getAccount(env, path.slice(9));
    if (request.method === "GET" && path.startsWith("/job/")) return getJob(env, decodeURIComponent(path.slice(5)));
    if (request.method === "GET" && path.startsWith("/scan/")) return getScan(env, decodeURIComponent(path.slice(6)));
    if (request.method !== "POST") return oops(405, "method", "POST only.");
    // Owner's batch runs (the sample accounts) send ADMIN_TOKEN and skip the visitor limits.
    const sent = request.headers.get("x-admin-token");
    const admin = Boolean(env.ADMIN_TOKEN) && sent === env.ADMIN_TOKEN;
    // The page's owner mode (?admin=<password>) may send BYPASS_PASSWORD instead: it skips the visitor
    // limits like the token (same daily ADMIN_WORDS_PER_DAY cap) but doesn't open the /admin endpoints.
    const bypass = admin || (Boolean(env.BYPASS_PASSWORD) && sent === env.BYPASS_PASSWORD);
    const ip = bypass ? ADMIN : request.headers.get("CF-Connecting-IP") || "unknown";
    try {
      if (path === "/transcribe") return await transcribeLink(request, env, ctx, ip);
      if (path === "/upload") return await transcribeUpload(request, env, ip);
      if (path === "/check") return await check(request, env, ctx, ip);
      if (path === "/scan") return await startScan(request, env, ip);
      // The page's corner lock asks whether a typed password works before saving it.
      if (path === "/owner") return json({ ok: bypass });
      // After a container deploy the running fetcher keeps its old image until it sleeps; the deploy
      // script calls this so the next request starts the new one.
      // Pangram calls and words per UTC day, for michael-han.com/usage.
      if (path === "/admin/usage") {
        if (!admin) return oops(403, "forbidden", "Owner only.");
        const stub = env.BUDGET.get(env.BUDGET.idFromName("global"));
        return json(await (await stub.fetch("https://budget/", { method: "POST", body: JSON.stringify({ op: "report" }) })).json());
      }
      if (path === "/admin/restart-fetcher") {
        if (!admin) return oops(403, "forbidden", "Owner only.");
        await getContainer(env.FETCHER).stop();
        return json({ ok: true });
      }
      if (path === "/admin/list") {
        if (!admin) return oops(403, "forbidden", "Owner only.");
        const q = new URL(request.url).searchParams;
        return json({ posts: await listProfile(env, q.get("platform") || "tiktok", String(q.get("u") || ""), true) });
      }
      return oops(404, "not_found", "No such endpoint.");
    } catch (e) {
      console.error(e);
      return oops(500, "internal", "Something broke on our side. Try again in a moment.");
    }
  },
};

const ADMIN = "admin";

async function allow(env, ip, kind, perHour, perDay = 0) {
  if (ip === ADMIN) return { ok: true };
  const stub = env.BUDGET.get(env.BUDGET.idFromName("global"));
  const r = await (await stub.fetch("https://budget/", {
    method: "POST",
    body: JSON.stringify({ ip, kind, perHour, perDay }),
  })).json();
  return r;
}

function limited(r) {
  return r.why === "day"
    ? oops(429, "daily_cap", "The checker hit its daily limit. It resets at midnight UTC.")
    : oops(429, "rate_limited", "That's a lot of checks. Give it a bit and try again.");
}

// Stable cache key for a post: platform + id where the link shape gives one.
function postKey(link) {
  let u;
  try { u = new URL(link); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  let m;
  if (/instagram\.com$/.test(host) && (m = u.pathname.match(/\/(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,})/)))
    return `instagram/${m[1]}`;
  if (/tiktok\.com$/.test(host) && (m = u.pathname.match(/\/video\/(\d+)/))) return `tiktok/${m[1]}`;
  if (/(^|\.)youtube\.com$/.test(host)) {
    const v = u.searchParams.get("v") || (u.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/) || [])[1];
    if (/^[\w-]{11}$/.test(v || "")) return `youtube/${v}`;
  }
  if (host === "youtu.be" && (m = u.pathname.match(/^\/([\w-]{11})/))) return `youtube/${m[1]}`;
  return null;
}

function okHost(link) {
  try {
    const h = new URL(link).hostname.toLowerCase();
    return /(^|\.)instagram\.com$|(^|\.)tiktok\.com$|^instagr\.am$|(^|\.)youtube\.com$|^youtu\.be$/.test(h);
  } catch { return false; }
}

// Link checks run as a job in a Durable Object (one per post), driven by its alarm. The job finishes
// and saves its transcript even if the visitor closes the tab, and a reload or a second visitor
// pasting the same link attaches to the running job instead of downloading it again.
async function transcribeLink(request, env, ctx, ip) {
  const { url: raw, async: isAsync } = await request.json().catch(() => ({}));
  const link = String(raw || "").trim().replace(/^http:/, "https:");
  if (!okHost(link)) return oops(400, "bad_url", "Paste an Instagram reel, TikTok or YouTube link.");

  const key = await resolveKey(env, link);
  if (key) {
    const hit = await env.RESULTS.get(`t:${key}`, "json");
    if (hit) return json(await withVerdict(env, { status: "done", ...hit, ref: key, cached: true }));
  }

  const id = key ? key.replace("/", "-") : "u-" + (await sha256(link)).slice(0, 20);
  const stub = env.JOBS.get(env.JOBS.idFromName(id));
  let job = await (await stub.fetch("https://job/")).json();
  // The saved transcript (t:) is the source of truth: a finished job whose t: was deleted (a bad
  // download cleared by hand) runs again instead of serving its old result.
  const redo = Boolean(key) && job.status === "done";
  if ((job.status === "working" && !isStale(job)) || (job.status === "done" && !redo)) return answer(env, id, job, isAsync, stub);

  if (ip !== ADMIN && !(await env.LINK_LIMITER.limit({ key: ip })).success) return limited({});
  const gate = await allow(env, ip, "transcribe", Number(env.TRANSCRIBES_PER_HOUR || 30));
  if (!gate.ok) return limited(gate);
  job = await (await stub.fetch("https://job/", { method: "POST", body: JSON.stringify({ link, key, redo }) })).json();
  return answer(env, id, job, isAsync, stub);
}

// The page asks with async:true and polls /job/<id>. Older copies of the page (browsers may keep one
// for a few minutes after a deploy) expect the transcript in this response, so wait for it here.
async function answer(env, id, job, isAsync, stub) {
  const started = Date.now();
  while (!isAsync && job.status === "working" && !isStale(job) && Date.now() - started < 110e3) {
    await new Promise((r) => setTimeout(r, 1500));
    job = await (await stub.fetch("https://job/")).json();
  }
  const view = await withVerdict(env, jobView(id, job));
  if (!isAsync && view.status === "error") return oops(422, view.error, view.message);
  return json(view);
}

// Share links (vm.tiktok.com/…, tiktok.com/t/…, instagram.com/share/…) carry no post id, and every
// share makes a new one. Follow the redirect to the real post so a reel shared twice still hits the
// saved transcript; remember the answer forever (l:) so the redirect is only followed once.
async function resolveKey(env, link) {
  const direct = postKey(link);
  if (direct) return direct;
  const lk = `l:${(await sha256(link)).slice(0, 32)}`;
  const known = await env.RESULTS.get(lk);
  if (known) return known;
  let url = link;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const r = await fetch(url, {
        redirect: "manual",
        headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" },
        signal: AbortSignal.timeout(4000),
      });
      const next = r.headers.get("Location");
      if (!next) break;
      url = new URL(next, url).href;
      const key = postKey(url);
      if (key) { await env.RESULTS.put(lk, key); return key; }
    }
  } catch (e) { console.log("resolve", link, String(e)); }
  return null;
}

// A post that was already judged answers with its verdict too, so the page shows it in one step
// with no second request. Verdicts are found by the transcript's words (p:), the same way /check does.
async function withVerdict(env, view) {
  if (view.status !== "done" || !view.text || !view.ref) return view;
  try {
    const j = await judgeable(view.text);
    if (!j.text) return view;
    const whole = j.fullHash && await env.RESULTS.get(`pf:${j.fullHash}`, "json");
    const hit = whole || await env.RESULTS.get(`p:${j.hash}`, "json");
    if (hit) {
      const v = whole || { ...hit, ...extent(j) };
      view.verdict = { ...v, id: await saveCheck(env, view.ref, j, v), cached: true };
    }
  } catch (e) { console.error("withVerdict", e); }
  return view;
}

// The words Pangram is (or would be) asked about, and their hash: the cache key for its verdict.
// A long script is judged in two parts: the first 600 words, then (unless that was already fully AI
// or fully human, or the visitor asks) the rest up to MAX_CHECK_WORDS. part 1 = the rest.
// full: the whole script, normalized; fullHash: the cache key (pf:) of the merged verdict.
async function judgeable(raw, part = 0) {
  const full = String(raw || "").replace(/\s+/g, " ").trim();
  const words = full ? full.split(" ") : [];
  const head = words.length <= MAX_WORDS + HEAD_SLACK ? words.length : MAX_WORDS;
  const end = Math.min(words.length, MAX_CHECK_WORDS);
  const rest = Math.max(0, end - head);
  const text = (part === 0 ? words.slice(0, head) : words.slice(head, end)).join(" ");
  return {
    text: words.length < 15 || (part === 1 && !rest) ? "" : text, words: words.length, head, rest, full,
    truncated: head < words.length, hash: await sha256(text),
    fullHash: rest ? await sha256(words.slice(0, end).join(" ")) : null,
  };
}

// How much of the script a verdict covers, sent with every first-part answer.
const extent = (j) => ({ total_words: j.words, checked_words: j.head, rest_words: j.rest });

// One verdict for the whole check from the first part's and the rest's, weighted by their words.
// Pangram's offsets in the rest move past the first part's text (joined by one space).
function mergeVerdicts(a, b, j) {
  const [n1, n2] = [j.head, j.rest];
  const n = n1 + n2;
  const mix = (k) => ((a[k] || 0) * n1 + (b[k] || 0) * n2) / n;
  const [ai, assisted, human] = [mix("fraction_ai"), mix("fraction_ai_assisted"), mix("fraction_human")];
  let headline = a.headline, short = a.prediction_short, prediction = a.prediction;
  if (a.headline !== b.headline) {
    [headline, short] = human >= 0.999 ? ["Human Written", "Human"]
      : human >= 0.75 ? ["Mostly Human Written", "Human"]
      : ai >= 0.9 ? ["AI Generated", "AI"]
      : ["AI Detected", "Mixed"];
    const say = (v) => String(v.headline || "unclear").toLowerCase().replace(/\bai\b/g, "AI");
    prediction = `The first ${n1.toLocaleString("en-US")} words read as ${say(a)}, the other ${n2.toLocaleString("en-US")} as ${say(b)}.`;
  }
  const off = String(a.text || "").length + 1;
  const part = (v, words) => ({
    words, headline: v.headline, prediction_short: v.prediction_short, fraction_ai: v.fraction_ai,
    fraction_ai_assisted: v.fraction_ai_assisted, fraction_human: v.fraction_human, dashboard_link: v.dashboard_link || null,
  });
  return {
    headline, prediction, prediction_short: short,
    fraction_ai: ai, fraction_ai_assisted: assisted, fraction_human: human,
    text: `${a.text || ""} ${b.text || ""}`, version: a.version, dashboard_link: a.dashboard_link || null,
    truncated: n < j.words ? n : false,
    windows: [...(a.windows || []), ...(b.windows || []).map((w) => ({ ...w, start: w.start + off, end: w.end + off }))],
    parts: [part(a, n1), part(b, n2)],
    total_words: j.words, checked_words: n, rest_words: 0,
  };
}

async function getJob(env, id) {
  if (!/^[a-z]+-[\w-]{3,80}$|^u-[0-9a-f]{20}$/.test(id)) return oops(404, "not_found", "No such job.");
  const job = await (await env.JOBS.get(env.JOBS.idFromName(id)).fetch("https://job/")).json();
  if (job.status === "none") return oops(404, "not_found", "That check isn't running any more. Start it again.");
  return json(await withVerdict(env, jobView(id, job)));
}

const isStale = (job) => Date.now() - (job.updated || 0) > 4 * 60e3;

function jobView(id, job) {
  if (job.status === "done") return { status: "done", job: id, ...job.result };
  if (job.status === "error") return { status: "error", job: id, error: job.error, message: job.message };
  return { status: isStale(job) ? "error" : "working", job: id, stage: job.stage,
    ...(isStale(job) ? { error: "stalled", message: "That check stalled. Start it again." } : {}) };
}

export class Jobs extends DurableObject {
  async fetch(request) {
    if (request.method === "POST") {
      const { link, key, redo } = await request.json();
      const now = Date.now();
      const old = await this.ctx.storage.get("job");
      if (old && ((old.status === "done" && !redo) || (old.status === "working" && !isStale(old)))) return Response.json(old);
      const job = { link, key, status: "working", stage: "fetch", started: now, updated: now };
      await this.ctx.storage.put("job", job);
      await this.ctx.storage.setAlarm(now);
      return Response.json(job);
    }
    const job = (await this.ctx.storage.get("job")) || { status: "none" };
    if (job.result?.chunks) {
      const keys = [...Array(job.result.chunks).keys()].map((i) => `r${i}`);
      const parts = await this.ctx.storage.get(keys);
      job.result = JSON.parse(keys.map((k) => parts.get(k)).join(""));
    }
    return Response.json(job);
  }

  async alarm() {
    const job = await this.ctx.storage.get("job");
    if (!job || job.status !== "working") return;
    const set = async (patch) => {
      Object.assign(job, patch, { updated: Date.now() });
      await this.ctx.storage.put("job", job);
    };
    // Keep `updated` fresh while the download runs, so a slow fetch isn't mistaken for a stall.
    const beat = setInterval(() => set({}).catch(() => {}), 30e3);
    try {
      const out = await runTranscription(this.env, job.link, job.key, (stage) => set({ stage }));
      // A Durable Object value holds at most 128 KiB; a long video's transcript is stored in pieces.
      const str = JSON.stringify(out);
      if (str.length > 100_000) {
        const n = Math.ceil(str.length / 100_000);
        const pieces = {};
        for (let i = 0; i < n; i++) pieces[`r${i}`] = str.slice(i * 100_000, (i + 1) * 100_000);
        await this.ctx.storage.put(pieces);
        await set({ status: "done", stage: "done", result: { chunks: n } });
      } else await set({ status: "done", stage: "done", result: out });
    } catch (e) {
      await set({ status: "error", error: e.code || "internal", message: e.message || "Something broke. Try again." });
    } finally {
      clearInterval(beat);
    }
  }
}

// YouTube often refuses downloads from cloud IPs ("sign in to confirm you're not a bot"). Then the
// same request goes to the fetcher on the Mac mini (container/server.py behind a Cloudflare Tunnel,
// MINI_FETCH_URL + MINI_FETCH_KEY), which asks from a home connection.
async function fetchMedia(env, link) {
  const fetcher = getContainer(env.FETCHER);
  await fetcher.startAndWaitForPorts?.({ ports: 8080 }).catch(() => {});
  const body = JSON.stringify({ url: link });
  let res = await fetcher.fetch(new Request("http://fetcher/audio", {
    method: "POST", headers: { "Content-Type": "application/json" }, body,
  }));
  const youtube = /^youtube\//.test(postKey(link) || "") || /youtu\.?be/i.test(link);
  if (!res.ok && youtube && env.MINI_FETCH_URL && [403, 502, 504].includes(res.status)) {
    console.log("fetch: container refused YouTube, trying the mini", res.status);
    try {
      const mini = await fetch(env.MINI_FETCH_URL.replace(/\/$/, "") + "/audio", {
        method: "POST", body, signal: AbortSignal.timeout(480e3),
        headers: { "Content-Type": "application/json", "X-Fetch-Key": env.MINI_FETCH_KEY || "" },
      });
      if (mini.ok || mini.status < 500) res = mini;
    } catch (e) { console.error("mini fetch", String(e)); }
  }
  if (!res.ok) {
    let b = {};
    try { b = await res.json(); } catch {}
    throw Object.assign(new Error(b.message || "Couldn't download that video."), { code: b.error || "fetch_failed" });
  }
  return res;
}

async function runTranscription(env, link, key, onStage) {
  const res = await fetchMedia(env, link);
  let out;
  if ((res.headers.get("Content-Type") || "").includes("json")) {
    // A YouTube video's own captions: no Whisper needed.
    const { captions, meta } = await res.json();
    const segments = captions.segments || [];
    const text = segments.map((s) => s[1]).join(" ").replace(/\s+/g, " ").trim();
    out = { text, words: text ? text.split(" ").length : 0, language: captions.lang || null,
      duration: meta.duration || null, segments, source: captions.kind === "auto" ? "youtube-auto" : "youtube-captions", meta };
  } else {
    const meta = JSON.parse(atob(res.headers.get("X-Meta") || "e30="));
    const audio = await res.arrayBuffer();
    await onStage("transcribe");
    out = { ...(await whisper(env, audio)), source: "whisper", meta };
  }
  const meta = out.meta;
  // Short links (vm.tiktok.com/…) have no id in them; the downloader reports the real one.
  const ref = key || (meta.platform && meta.id ? `${meta.platform}/${meta.id}` : null);
  if (ref) {
    await env.RESULTS.put(`t:${ref}`, JSON.stringify(out));
    if (!key) await env.RESULTS.put(`l:${(await sha256(link)).slice(0, 32)}`, ref);
    if (meta.platform && meta.id && `${meta.platform}/${meta.id}` !== ref)
      await env.RESULTS.put(`t:${meta.platform}/${meta.id}`, JSON.stringify(out));
  }
  return { ...out, ref };
}

async function transcribeUpload(request, env, ip) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > 100 * 1024 * 1024) return oops(413, "too_big", "That file is over 100 MB.");
  if (ip !== ADMIN && !(await env.LINK_LIMITER.limit({ key: ip })).success) return limited({});
  const gate = await allow(env, ip, "transcribe", Number(env.TRANSCRIBES_PER_HOUR || 30));
  if (!gate.ok) return limited(gate);
  const fetcher = getContainer(env.FETCHER);
  await fetcher.startAndWaitForPorts?.({ ports: 8080 }).catch(() => {});
  const res = await fetcher.fetch(new Request("http://fetcher/convert", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: request.body,
  }));
  if (!res.ok) return passError(res);
  const out = { ...(await whisper(env, await res.arrayBuffer())), meta: { platform: "upload" } };
  const ref = out.text ? `upload/${(await sha256(out.text)).slice(0, 16)}` : null;
  if (ref) await env.RESULTS.put(`t:${ref}`, JSON.stringify(out));
  return json({ ...out, ref });
}

async function passError(res) {
  let body;
  try { body = await res.json(); } catch { body = { error: "fetch_failed", message: "Couldn't download that video." }; }
  return json(body, res.status >= 400 && res.status < 600 ? res.status : 502);
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Whisper fills music-only stretches with confident filler ("Thank you."). Drop those lines and
// segments far too sparse to be speech.
const FILLER = new Set(["thank you", "thank you very much", "thanks for watching", "thank you for watching",
  "you", "bye", "please subscribe", "music", "subtitles by the amaraorg community"]);

// Workers AI's GPUs sometimes fail a request outright ("3043: ... CUDA failed with error out of
// memory", capacity, timeouts). Those pass on a retry, so try turbo a few times, then the older
// whisper model (a different pool), and only then give up with a plain message.
const TRANSIENT_AI = /out of memory|3043|3040|capacity|overloaded|timed? ?out|unavailable|internal server error|50[234]/i;

async function runWhisper(env, audio) {
  const b64 = toBase64(audio);
  const turbo = () => env.AI.run(WHISPER, { audio: b64, task: "transcribe", vad_filter: true,
    condition_on_previous_text: false });
  const plan = [[turbo, 0], [turbo, 1500], [turbo, 4000],
    [() => env.AI.run(WHISPER_FALLBACK, { audio: [...new Uint8Array(audio)] }), 0]];
  let last;
  for (const [run, wait] of plan) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      return await run();
    } catch (e) {
      last = e;
      console.error("whisper", String(e?.message || e).slice(0, 200));
      if (!TRANSIENT_AI.test(String(e?.message || e))) break;
    }
  }
  throw Object.assign(new Error("Transcription is overloaded right now. Try this one again in a minute."),
    { code: "transcribe_failed", detail: String(last?.message || last).slice(0, 200) });
}

// The fetcher's MP3 is 32 kbps CBR (4,000 bytes a second), so a long one is cut into ~10-minute
// pieces at MP3 frame starts and each piece goes to Whisper on its own, timestamps shifted back.
const CHUNK_BYTES = 2_400_000;
function mp3Chunks(audio) {
  const b = new Uint8Array(audio);
  if (b.length <= CHUNK_BYTES * 1.2) return [[audio, 0]];
  const out = [];
  let start = 0;
  while (start < b.length) {
    let end = Math.min(start + CHUNK_BYTES, b.length);
    if (b.length - end < CHUNK_BYTES * 0.2) end = b.length;
    while (end < b.length && !(b[end] === 0xff && (b[end + 1] & 0xe0) === 0xe0)) end++;
    out.push([audio.slice(start, end), start / 4000]);
    start = end;
  }
  return out;
}

async function whisper(env, audio) {
  const parts = [];
  for (const [piece, offset] of mp3Chunks(audio)) parts.push([await runWhisper(env, piece), offset]);
  const r = parts[0][0];
  const segs = parts.every(([p]) => Array.isArray(p.segments))
    ? parts.flatMap(([p, off]) => p.segments.map((s) => ({ ...s, start: (s.start || 0) + off, end: (s.end || 0) + off })))
    : null;
  if (!segs && parts.length > 1) r.text = parts.map(([p]) => String(p.text || "").trim()).join(" ");
  let text, kept = null;
  if (segs) {
    kept = segs.filter((s) => {
      const t = String(s.text || "").trim();
      const norm = t.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
      const dur = Math.max((s.end || 0) - (s.start || 0), 0.1);
      const words = t.split(/\s+/).filter(Boolean).length;
      if (!t || FILLER.has(norm)) return false;
      if (dur > 8 && words / dur < 0.3) return false;
      if ((s.no_speech_prob || 0) > 0.6 && (s.avg_logprob || 0) < -1) return false;
      return true;
    });
    text = kept.map((s) => s.text.trim()).join(" ");
  } else {
    text = String(r.text || "").trim();
  }
  text = text.replace(/\s+/g, " ").trim();
  return {
    text,
    words: text ? text.split(" ").length : 0,
    language: r.transcription_info?.language || null,
    duration: parts.length > 1 ? audio.byteLength / 4000 : r.transcription_info?.duration || null,
    ...(kept ? { segments: kept.map((s) => [Math.round(s.start * 10) / 10, s.text.trim()]) } : {}),
  };
}

async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function check(request, env, ctx, ip) {
  if (!env.PANGRAM_API_KEY) return oops(503, "no_key", "Pangram isn't connected yet.");
  const { text: raw, ref, rest } = await request.json().catch(() => ({}));
  const j = await judgeable(raw);
  if (!j.text) return oops(400, "too_short", "There's not enough speech here to judge (under 15 words).");
  try {
    const whole = j.fullHash && await env.RESULTS.get(`pf:${j.fullHash}`, "json");
    if (whole) return json({ ...whole, id: await saveCheck(env, ref, j, whole), cached: true });
    if (!rest || !j.rest) {
      const { cached, ...v } = await pangramVerdict(env, j.text, j.hash, j.truncated, ip);
      const out = { ...v, ...extent(j) };
      return json({ ...out, id: await saveCheck(env, ref, j, out), ...(cached ? { cached } : {}) });
    }
    // The rest of a long script: only once its first part has a verdict.
    const first = await env.RESULTS.get(`p:${j.hash}`, "json");
    if (!first) return oops(409, "no_first_part", "Check the first part of this script first.");
    const r = await judgeable(raw, 1);
    const { cached, ...second } = await pangramVerdict(env, r.text, r.hash, false, ip, { rest: true });
    const out = mergeVerdicts(first, second, j);
    await env.RESULTS.put(`pf:${j.fullHash}`, JSON.stringify(out));
    return json({ ...out, id: await saveCheck(env, ref, j, out) });
  } catch (e) {
    if (e.status) return oops(e.status, e.code, e.message);
    throw e;
  }
}

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

// Pangram's verdict on these words: from the cache (p:) when they were judged before, otherwise a paid
// call, counted against the limits. Throws {status, code, message} when it can't answer.
// opts.scan: a step of an account scan, which counts toward the daily cap but not the per-IP hour.
// opts.rest: the rest of a long script whose first part was a check of its own; only the daily word cap.
async function pangramVerdict(env, text, hash, truncated, ip, opts = {}) {
  const hit = await env.RESULTS.get(`p:${hash}`, "json");
  if (hit) return { ...hit, cached: true };
  const headers = { "x-api-key": env.PANGRAM_API_KEY, "Content-Type": "application/json" };
  // A Pangram task already submitted for these words (the visitor left or it timed out) is picked
  // back up instead of paid for again.
  let task_id = await env.RESULTS.get(`pt:${hash}`);
  if (!task_id) {
    if (!opts.scan && !opts.rest && ip !== ADMIN && !(await env.CHECK_LIMITER.limit({ key: ip })).success) throw rateFail({});
    const gate = opts.rest ? { ok: true }
      : opts.scan
      ? await allow(env, ip === ADMIN ? ADMIN : "scan", "check", 100000, Number(env.CHECKS_PER_DAY || 150))
      : await allow(env, ip, "check", Number(env.CHECKS_PER_HOUR || 10), Number(env.CHECKS_PER_DAY || 150));
    if (!gate.ok) throw rateFail(gate);
    // The hard money cap: Pangram words per UTC day, one budget for visitors, one for the owner's runs.
    const spend = await (await env.BUDGET.get(env.BUDGET.idFromName("global")).fetch("https://budget/", {
      method: "POST",
      body: JSON.stringify({
        op: "pangram", words: text.split(" ").length, who: ip === ADMIN ? "admin" : "public",
        cap: Number(ip === ADMIN ? env.ADMIN_WORDS_PER_DAY || 30000 : env.PANGRAM_WORDS_PER_DAY || 20000),
      }),
    })).json();
    if (!spend.ok) throw fail(429, "daily_cap", ip === ADMIN
      ? "Your own daily Pangram budget (ADMIN_WORDS_PER_DAY) is used up. It resets at midnight UTC."
      : "The checker hit its daily limit. It resets at midnight UTC.");
    const sub = await fetch(`${PANGRAM}/task`, {
      method: "POST", headers,
      body: JSON.stringify({ text, model: env.PANGRAM_MODEL || "pangram-4", public_dashboard_link: true }),
    });
    if (!sub.ok) throw await pangramError(sub);
    ({ task_id } = await sub.json());
    await env.RESULTS.put(`pt:${hash}`, task_id, { expirationTtl: 86400 });
  }
  const started = Date.now();
  while (Date.now() - started < 60e3) {
    const poll = await fetch(`${PANGRAM}/task/${task_id}`, { headers });
    if (poll.status === 404) { await env.RESULTS.delete(`pt:${hash}`); throw fail(503, "pangram_lost", "Pangram lost that request. Try again."); }
    if (!poll.ok) throw await pangramError(poll);
    const r = await poll.json();
    if (r.stage === "STAGE_FAILED") { await env.RESULTS.delete(`pt:${hash}`); throw fail(422, "pangram_failed", r.headline || "Pangram couldn't analyse this text."); }
    if (r.stage === "STAGE_SUCCESS" || typeof r.fraction_ai === "number") {
      const out = {
        headline: r.headline, prediction: r.prediction, prediction_short: r.prediction_short,
        fraction_ai: r.fraction_ai, fraction_ai_assisted: r.fraction_ai_assisted, fraction_human: r.fraction_human,
        text: r.text, version: r.version, dashboard_link: r.dashboard_link || null, truncated: truncated ? MAX_WORDS : false,
        windows: (r.windows || []).map((w) => ({
          label: w.label, confidence: w.confidence, score: w.ai_assistance_score,
          start: w.start_index, end: w.end_index,
        })),
      };
      await env.RESULTS.put(`p:${hash}`, JSON.stringify(out));
      return out;
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw fail(504, "pangram_timeout", "Pangram is still working on it. Try again in a moment; it'll pick up the same request.");
}

function rateFail(r) {
  return r.why === "day"
    ? fail(429, "daily_cap", "The checker hit its daily limit. It resets at midnight UTC.")
    : fail(429, "rate_limited", "That's a lot of checks. Give it a bit and try again.");
}

async function pangramError(res) {
  const why = {
    401: ["no_key", "Pangram rejected the API key."],
    402: ["no_credits", "Pangram checks are paused until its credits renew."],
    429: ["rate_limited", "Pangram is rate-limiting us. Try again in a minute."],
  }[res.status] || ["pangram_error", `Pangram returned an error (${res.status}).`];
  console.error("pangram", res.status, (await res.text()).slice(0, 300));
  return fail(res.status === 401 || res.status === 402 ? 503 : 502, why[0], why[1]);
}

// A saved check: the verdict Pangram actually gave, the whole script (j.full, from judgeable) and, when
// the client names a transcript we stored (ref) whose script or caption is exactly those words, that
// post's details. Ids are derived from the inputs, so checking the same thing twice gives the same link;
// when the rest of a long script is checked later, the same link gets the merged verdict.
async function saveCheck(env, ref, j, verdict) {
  let meta = null, kind = "text";
  const r = typeof ref === "string" && /^[a-z]+\/[\w-]{3,80}$/.test(ref) ? ref : null;
  if (r) {
    const t = await transcriptFor(env, r);
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    if (t && norm(t.text) === j.full) { meta = t.meta || null; kind = "transcript"; }
    else if (t && norm(t.meta?.caption) === j.full) { meta = t.meta || null; kind = "caption"; }
  }
  const id = (await sha256(`${kind === "text" ? "" : r}|${j.full === j.text ? j.hash : j.fullHash || j.hash}`)).slice(0, 12);
  const key = `r:${id}`;
  const old = await env.RESULTS.get(key, "json");
  if (!old || (verdict.parts && !old.verdict?.parts)) {
    await env.RESULTS.put(key, JSON.stringify({
      id, kind, ref: kind === "text" ? null : r, meta, text: j.full, verdict, savedAt: old?.savedAt || new Date().toISOString(),
    }));
  }
  // Reel verdicts (not captions or pasted text) count toward the account's stats.
  if (kind === "transcript") await recordForAccount(env, r, id, meta, verdict).catch((e) => console.error("account", e));
  return id;
}

// KV can take up to a minute to show a value written elsewhere, so a transcript the job just saved
// may not be visible yet. The job's Durable Object always has it.
async function transcriptFor(env, ref) {
  const t = await env.RESULTS.get(`t:${ref}`, "json");
  if (t || ref.startsWith("upload/")) return t;
  const job = await (await env.JOBS.get(env.JOBS.idFromName(ref.replace("/", "-"))).fetch("https://job/")).json();
  return job.status === "done" ? job.result : null;
}

/* ---------- per-account stats ---------- */

// Accounts are keyed by the platform's numeric account id, which survives renames.
function accountKey(meta) {
  const platform = String(meta?.platform || "");
  const handle = String(meta?.handle || (platform === "tiktok" ? meta?.uploader : "") || "");
  if (!/^(instagram|tiktok)$/.test(platform) || !/^[\w.-]{1,64}$/.test(handle)) return null;
  return `${platform}/${handle}`;
}

// The creator's display name, or null when all we know is the @username.
function creatorName(meta) {
  const name = meta?.name || (meta?.platform === "instagram" ? meta?.uploader : null);
  return name && name !== meta?.username ? String(name).slice(0, 100) : null;
}

function profileUrl(platform, username) {
  if (!username) return null;
  return platform === "tiktok" ? `https://www.tiktok.com/@${username}` : `https://www.instagram.com/${username}/`;
}

async function recordForAccount(env, ref, id, meta, v) {
  const acct = accountKey(meta);
  if (!acct) return;
  const [platform] = acct.split("/");
  const username = meta.username || (platform === "tiktok" ? meta.uploader : null);
  const stub = env.ACCOUNTS.get(env.ACCOUNTS.idFromName(acct));
  await stub.fetch("https://acct/", {
    method: "POST",
    body: JSON.stringify({
      // Only a real display name: a TikTok checked before the fetcher sent `name` has just its
      // @username in uploader, and the account keeps whatever better name it already has.
      profile: { key: acct, platform, name: creatorName(meta), username: username || null },
      post: {
        ref, id, url: meta.url || null,
        caption: String(meta.caption || "").replace(/\s+/g, " ").trim().slice(0, 140),
        short: v.prediction_short || null, headline: v.headline || null,
        ai: v.fraction_ai ?? null, assisted: v.fraction_ai_assisted ?? null, human: v.fraction_human ?? null,
        duration: meta.duration || null,
      },
    }),
  });
}

// Go by the headline people see ("AI Detected" can come with prediction_short "Mixed").
function verdictClass(headline, short) {
  const h = String(headline || "").toLowerCase();
  if (/human/.test(h)) return "human";
  if (/assist|mixed/.test(h)) return "mixed";
  if (/\bai\b/.test(h)) return "ai";
  const s = String(short || "").toLowerCase();
  return s === "ai" ? "ai" : s === "human" ? "human" : s === "mixed" ? "mixed" : "unknown";
}

export class Accounts extends DurableObject {
  async fetch(request) {
    if (request.method === "POST") {
      const { profile, post } = await request.json();
      const old = (await this.ctx.storage.get("profile")) || {};
      const keep = Object.fromEntries(Object.entries(profile).filter(([, v]) => v));
      await this.ctx.storage.put("profile", { ...old, ...keep });
      const prev = await this.ctx.storage.get(`p:${post.ref}`);
      await this.ctx.storage.put(`p:${post.ref}`, { ...post, at: prev?.at || Date.now() });
      return Response.json({ ok: true });
    }
    const profile = await this.ctx.storage.get("profile");
    if (!profile) return Response.json({ none: true });
    const posts = [...(await this.ctx.storage.list({ prefix: "p:" })).values()].sort((a, b) => b.at - a.at);
    return Response.json({ profile, posts });
  }
}

async function getAccount(env, rest) {
  const acct = decodeURIComponent(rest);
  if (!/^(instagram|tiktok)\/[\w.-]{1,64}$/.test(acct)) return oops(404, "not_found", "No such account.");
  const d = await (await env.ACCOUNTS.get(env.ACCOUNTS.idFromName(acct)).fetch("https://acct/")).json();
  if (d.none) return oops(404, "not_found", "No reels from this account have been checked yet.");
  const posts = d.posts;
  const n = posts.length;
  const count = (s) => posts.filter((p) => verdictClass(p.headline, p.short) === s).length;
  const avg = (k) => (n ? posts.reduce((t, p) => t + (p[k] || 0), 0) / n : 0);
  return json({
    ...d.profile,
    // Older TikTok accounts were saved with the @username as their name.
    name: d.profile.name && d.profile.name !== d.profile.username ? d.profile.name : null,
    profile_url: profileUrl(d.profile.platform, d.profile.username),
    totals: {
      reels: n, ai: count("ai"), mixed: count("mixed"), human: count("human"),
      avg_ai: avg("ai"), avg_assisted: avg("assisted"), avg_human: avg("human"),
      first_at: n ? Math.min(...posts.map((p) => p.at)) : null,
      last_at: n ? Math.max(...posts.map((p) => p.at)) : null,
    },
    posts,
  });
}

async function getResult(env, id) {
  if (!/^[0-9a-f]{12}$/.test(id)) return oops(404, "not_found", "That saved check doesn't exist.");
  const r = await env.RESULTS.get(`r:${id}`);
  if (!r) return oops(404, "not_found", "That saved check doesn't exist (or the link is mistyped).");
  return new Response(r, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
}

/* ---------- account scans ---------- */

// A scan lists an account's last 50 videos, keeps those at least `min` seconds long, orders them by
// views (sort "top", the default) or date ("new"), and checks them one after another (two at a time) in a
// Durable Object driven by its alarm, so it finishes even if the visitor leaves. Transcripts and
// verdicts go through the same caches as single checks, so videos checked before cost nothing.
// Scan ids are readable and per day: tiktok-<user>-<min seconds>[t = top]-<yyyymmdd>, or links-<hash> for a
// pasted list of links. Instagram profiles are listed through ScrapeCreators or Apify (listInstagram), TikTok's by yt-dlp.
const SCAN_TARGET = 10;       // verdicts wanted
const SCAN_MAX_TRIES = 16;    // videos tried at most (some have no speech, or are too long)
const SCAN_PARALLEL = 2;
const SCAN_LIST = 50;         // recent videos listed to choose from
const SCAN_ID = /^(tiktok|instagram|auto)-[\w.]{1,30}-\d{1,3}t?-\d{8}$|^links-[0-9a-f]{12}$/;

function profileOf(raw) {
  const s = String(raw || "").trim();
  let m = s.match(/^(?:https?:\/\/)?(?:www\.|m\.)?tiktok\.com\/@([\w.]{1,30})\/?(?:[?#].*)?$/i);
  if (m) return { platform: "tiktok", username: m[1].toLowerCase() };
  m = s.match(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([\w.]{1,30})\/?(?:[?#].*)?$/i);
  if (m && !/^(p|reels?|tv|stories|explore|accounts|share|direct)$/i.test(m[1]))
    return { platform: "instagram", username: m[1].toLowerCase() };
  return null;
}

async function startScan(request, env, ip) {
  if (!env.PANGRAM_API_KEY) return oops(503, "no_key", "Pangram isn't connected, so accounts can't be scanned right now.");
  const body = await request.json().catch(() => ({}));
  const input = String(body.input || "").trim();
  const sort = body.sort === "new" ? "new" : "top";
  const min = [0, 30, 60].includes(Number(body.min)) ? Number(body.min) : sort === "top" ? 30 : 0;
  const links = [...new Set((input.match(/https?:\/\/\S+?(?=https?:\/\/|\s|$)/gi) || [])
    .map((l) => l.replace(/^http:/, "https:").replace(/[),.]+$/, "")).filter((l) => okHost(l) && !profileOf(l)))];

  let init;
  if (links.length >= 2) {
    const list = links.slice(0, SCAN_MAX_TRIES);
    init = { id: "links-" + (await sha256(list.join(" "))).slice(0, 12), links: list, min: 0 };
  } else {
    let who = profileOf(input);
    if (!who) {
      const h = input.replace(/^@/, "");
      if (!/^[\w.]{1,30}$/.test(h)) return oops(400, "bad_handle", "Type an @handle, or paste a profile link.");
      // A bare handle doesn't say which platform: "auto" looks on both (resolveHandle), unless the
      // visitor picked one. Without a lister (ScrapeCreators or Apify), Instagram can't be listed, so auto means TikTok.
      const pick = ["tiktok", "instagram"].includes(body.platform) ? body.platform : "auto";
      who = { platform: pick === "auto" && !igListing(env) ? "tiktok" : pick, username: h.toLowerCase() };
    }
    if (who.platform === "instagram" && !igListing(env))
      return oops(422, "ig_profiles", "Instagram won't list an account's reels without a login. Paste several of their reel links into the box instead, and they'll be checked together.");
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    init = { id: `${who.platform}-${who.username}-${min}${sort === "top" ? "t" : ""}-${day}`, ...who, min, sort };
  }

  const stub = env.SCANS.get(env.SCANS.idFromName(init.id));
  let scan = await (await stub.fetch("https://scan/")).json();
  // The owner scanning an account again re-runs a finished scan (saved transcripts and verdicts
  // make it cheap); visitors get the day's saved scan.
  const rerun = ip === ADMIN && scan.status === "done";
  if (scan.status !== "none" && scan.status !== "error" && !scan.halt && !rerun) return json(scanView(scan));
  if (ip !== ADMIN && !(await env.LINK_LIMITER.limit({ key: ip })).success) return limited({});
  const gate = await allow(env, ip, "scan", Number(env.SCANS_PER_HOUR || 3));
  if (!gate.ok) return oops(429, "rate_limited", "That's a lot of scans. Give it an hour and try again.");
  scan = await (await stub.fetch("https://scan/", { method: "POST", body: JSON.stringify({ ...init, admin: ip === ADMIN }) })).json();
  return json(scanView(scan));
}

async function getScan(env, id) {
  if (!SCAN_ID.test(id)) return oops(404, "not_found", "No such scan.");
  const scan = await (await env.SCANS.get(env.SCANS.idFromName(id)).fetch("https://scan/")).json();
  if (scan.status === "none") return oops(404, "not_found", "That scan doesn't exist (or the link is mistyped).");
  return json(scanView(scan));
}

// The scan plus its report: averages over the judged videos, overall and by length.
function scanView(s) {
  if (s.status === "none") return s;
  const done = (s.items || []).filter((i) => i.state === "done" && i.verdict);
  const cls = (i) => verdictClass(i.verdict.headline, i.verdict.short);
  const summarize = (list) => ({
    n: list.length,
    ai: list.filter((i) => cls(i) === "ai").length,
    mixed: list.filter((i) => cls(i) === "mixed").length,
    human: list.filter((i) => cls(i) === "human").length,
    avg_ai: list.length ? list.reduce((t, i) => t + (i.verdict.ai || 0), 0) / list.length : 0,
    avg_assisted: list.length ? list.reduce((t, i) => t + (i.verdict.assisted || 0), 0) / list.length : 0,
    avg_human: list.length ? list.reduce((t, i) => t + (i.verdict.human || 0), 0) / list.length : 0,
  });
  const lengths = [["Under 30 seconds", 0, 30], ["30 to 60 seconds", 30, 60], ["Over a minute", 60, Infinity]]
    .map(([label, lo, hi]) => ({ label, ...summarize(done.filter((i) => i.duration >= lo && i.duration < hi)) }))
    .filter((b) => b.n);
  const { admin, links, ...rest } = s;
  return {
    ...rest,
    profile_url: /^(tiktok|instagram)$/.test(s.platform || "") ? profileUrl(s.platform, s.username) : null,
    target: SCAN_TARGET,
    report: { ...summarize(done), lengths },
  };
}

async function listProfile(env, platform, username, admin) {
  if (platform === "instagram") return listInstagram(env, username, admin);
  const fetcher = getContainer(env.FETCHER);
  await fetcher.startAndWaitForPorts?.({ ports: 8080 }).catch(() => {});
  const res = await fetcher.fetch(new Request("http://fetcher/list", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ platform, username, limit: SCAN_LIST }),
  }));
  const raw = await res.text();
  let body = {};
  try { body = JSON.parse(raw); } catch {}
  if (!res.ok) console.error("list", res.status, raw.slice(0, 300));
  // No JSON error means the container itself didn't answer properly (often mid-update after a deploy).
  if (!res.ok) throw Object.assign(fail(res.status, body.error || "list_failed", body.message || "Couldn't list that account's videos just now. Try again in a minute."), { detail: `${res.status} ${raw.slice(0, 200)}` });
  return body.posts || [];
}

// Instagram won't list a profile's reels without a login, so a paid lister does it. ScrapeCreators first
// (listInstagramSC: 1 credit, about a tenth of a cent, per page of reels); if it has no key, is out of
// credit or fails, Apify's Instagram Reel Scraper (listInstagramApify). Listings are cached 6 hours (il:).
const igListing = (env) => Boolean(env.SCRAPECREATORS_API_KEY || env.APIFY_TOKEN);

async function listInstagram(env, username, admin) {
  if (!igListing(env)) throw fail(422, "ig_profiles", "Instagram accounts can't be listed right now. Paste several of their reel links instead.");
  const cacheKey = `il:${username}`;
  const cached = await env.RESULTS.get(cacheKey, "json");
  if (cached) return cached;
  let posts = null, scErr = null;
  if (env.SCRAPECREATORS_API_KEY) {
    try { posts = await listInstagramSC(env, username, admin); }
    catch (e) {
      // A missing or private account is an answer, not a failure: Apify would say the same.
      if (e?.code === "no_account") throw e;
      console.error("scrapecreators", e?.detail || e?.message || e);
      scErr = e;
    }
  }
  if (!posts) {
    const scWhy = scErr ? `sc: ${scErr.detail || scErr.message}` : "sc: no key";
    if (!env.APIFY_TOKEN) throw scErr?.code === "daily_cap" ? scErr
      : Object.assign(fail(422, "ig_profiles", "Instagram accounts can't be listed right now. Paste several of their reel links instead, or scan a TikTok account."), { detail: scWhy });
    try { posts = await listInstagramApify(env, username, admin); }
    catch (e) { throw Object.assign(e, { detail: `${scWhy} | apify: ${e.detail || e.message}`.slice(0, 400) }); }
  }
  await env.RESULTS.put(cacheKey, JSON.stringify(posts), { expirationTtl: 6 * 3600 });
  return posts;
}

// ScrapeCreators' reels endpoint (GET /v1/instagram/user/reels, header x-api-key): reels only, pinned ones
// left out, with captions, views, length and owner name (checked live 2026-12-02: 50 reels in ~15-40 s,
// 5 pages). Its docs say captions are left out; if that starts happening the check still fills the title in from yt-dlp. Pages through
// paging_info.max_id until SCAN_LIST reels. Capped per day for everyone together (SC_LISTS_PER_DAY).
async function listInstagramSC(env, username, admin) {
  const gate = await allow(env, admin ? ADMIN : "scrapecreators", "sclist", 100000, Number(env.SC_LISTS_PER_DAY || 300));
  if (!gate.ok) throw fail(429, "daily_cap", "Instagram scans hit their daily limit. It resets at midnight UTC; TikTok scans still work.");
  const posts = [], seen = new Set();
  let maxId = null;
  for (let page = 0; page < 6 && posts.length < SCAN_LIST; page++) {
    const q = new URLSearchParams({ handle: username });
    if (maxId) q.set("max_id", maxId);
    const res = await fetch(`https://api.scrapecreators.com/v1/instagram/user/reels?${q}`, {
      headers: { "x-api-key": env.SCRAPECREATORS_API_KEY },
      signal: AbortSignal.timeout(60e3),
    });
    const raw = await res.text();
    let body = {};
    try { body = JSON.parse(raw); } catch {}
    const detail = `${res.status} ${raw.slice(0, 200)}`;
    const gone = res.status === 404 || res.status === 403 || Number(body.errorStatus) === 404;
    if (gone && page === 0) {
      throw Object.assign(fail(404, "no_account", /private|restricted/i.test(body.message || "")
        ? `@${username}'s account is private.` : `Couldn't find reels from an Instagram account called @${username} (check the spelling).`), { detail });
    }
    if (!res.ok || body.success === false) {
      if (posts.length) break; // keep what the earlier pages gave
      const why = res.status === 401 ? "bad key" : res.status === 402 ? "out of credit" : `error ${res.status}`;
      throw Object.assign(fail(502, "list_failed", `ScrapeCreators: ${why}`), { detail });
    }
    for (const it of body.items || []) {
      const m = it?.media || it;
      if (!m?.code || seen.has(m.code)) continue;
      seen.add(m.code);
      const cap = typeof m.caption === "string" ? m.caption : m.caption?.text || "";
      posts.push({
        id: m.code,
        url: `https://www.instagram.com/reel/${m.code}/`,
        duration: typeof m.video_duration === "number" ? Math.round(m.video_duration) : null,
        views: m.play_count ?? m.ig_play_count ?? m.view_count ?? null,
        timestamp: Number(m.taken_at) || (m.created_at ? Math.floor(Date.parse(m.created_at) / 1000) || null : null),
        title: String(cap).replace(/\s+/g, " ").trim().slice(0, 140),
        name: m.user?.full_name || m.owner?.full_name || null,
      });
    }
    maxId = body.paging_info?.max_id;
    if (!maxId || body.paging_info?.more_available === false) break;
  }
  if (!posts.length) throw fail(404, "no_account", `Couldn't find reels from an Instagram account called @${username} (check the spelling).`);
  return posts.slice(0, SCAN_LIST);
}

// Apify's Instagram Reel Scraper (apify~instagram-reel-scraper, pay per reel: about $0.0026 each, so ~13
// cents for 50). Capped per day for everyone together (IG_LISTS_PER_DAY) and per run (maxTotalChargeUsd).
async function listInstagramApify(env, username, admin) {
  const gate = await allow(env, admin ? ADMIN : "apify", "iglist", 100000, Number(env.IG_LISTS_PER_DAY || 40));
  if (!gate.ok) throw fail(429, "daily_cap", "Instagram scans hit their daily limit. It resets at midnight UTC; TikTok scans still work.");
  const limit = SCAN_LIST;
  const res = await fetch(
    `https://api.apify.com/v2/acts/apify~instagram-reel-scraper/run-sync-get-dataset-items?maxItems=${limit}&maxTotalChargeUsd=0.20`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.APIFY_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ username: [username], resultsLimit: limit, skipPinnedPosts: true, skipTrialReels: true }),
      signal: AbortSignal.timeout(290e3),
    });
  const raw = await res.text();
  if (!res.ok) {
    console.error("apify", res.status, raw.slice(0, 300));
    // Out of credit (402), or the free plan's monthly usage spent (403 platform-feature-disabled): say what
    // still works instead of "something broke".
    if (res.status === 402 || (res.status === 403 && raw.includes("platform-feature-disabled")))
      throw Object.assign(fail(422, "ig_profiles", "Instagram accounts can't be listed right now. Paste several of their reel links instead, or scan a TikTok account."), { detail: `${res.status} ${raw.slice(0, 160)}` });
    const why = res.status === 401 ? "Apify rejected its token." : res.status === 402 ? "The Apify account is out of credit." : res.status === 408 ? "Instagram took too long to answer." : `Apify returned an error (${res.status}).`;
    throw Object.assign(fail(502, "list_failed", `Couldn't list that Instagram account: ${why}`), { detail: `${res.status} ${raw.slice(0, 200)}` });
  }
  let items = [];
  try { items = JSON.parse(raw); } catch {}
  if (!Array.isArray(items)) items = [];
  // Apify reports a missing or private account as an item with an error field and nothing else.
  const real = items.filter((i) => i && i.shortCode && !i.error);
  if (!real.length) {
    const err = items.find((i) => i?.error);
    throw Object.assign(fail(404, "no_account", err && /private/i.test(JSON.stringify(err))
      ? `@${username}'s account is private.` : `Couldn't find reels from an Instagram account called @${username} (check the spelling).`),
      { detail: JSON.stringify(err || items[0] || null).slice(0, 200) });
  }
  const posts = real
    .filter((i) => !i.type || i.type === "Video")
    .map((i) => ({
      id: i.shortCode,
      url: `https://www.instagram.com/reel/${i.shortCode}/`,
      duration: typeof i.videoDuration === "number" ? Math.round(i.videoDuration) : null,
      views: i.videoPlayCount ?? i.videoViewCount ?? null,
      timestamp: i.timestamp ? Math.floor(Date.parse(i.timestamp) / 1000) || null : null,
      title: String(i.caption || "").replace(/\s+/g, " ").trim().slice(0, 140),
      name: i.ownerFullName || null,
    }));
  return posts;
}

// A bare @handle: list it on TikTok and Instagram at once. On one only → scan that one. On both → the
// visitor chooses (the same handle is often a different person on each), and the Instagram listing is
// cached (il:) so choosing it doesn't pay for the listing twice.
async function resolveHandle(env, username, admin) {
  const tries = ["tiktok", "instagram"];
  const got = await Promise.allSettled(tries.map((p) => listProfile(env, p, username, admin)));
  const found = [], errors = [];
  got.forEach((r, i) => {
    if (r.status === "fulfilled" && r.value.length) found.push({ platform: tries[i], posts: r.value });
    else errors.push(r.status === "rejected" ? r.reason : fail(404, "no_account", "No videos."));
  });
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    return {
      choices: found.map((f) => {
        const newest = [...f.posts].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0] || {};
        return { platform: f.platform, name: f.posts.find((p) => p.name)?.name || null, latest: newest.title || "", count: f.posts.length };
      }),
    };
  }
  if (errors.every((e) => e?.code === "no_account" || e?.code === "private"))
    throw fail(404, "no_account", `Couldn't find an account called @${username} on TikTok or Instagram (check the spelling).`);
  throw errors.find((e) => e?.code !== "no_account") || fail(502, "list_failed", "Couldn't look that account up just now. Try again in a minute.");
}

// Errors that end the whole scan rather than just one video.
const SCAN_HALT = new Set(["daily_cap", "no_credits", "no_key"]);

async function scanItem(env, scan, it, save) {
  try {
    const key = await resolveKey(env, it.url);
    let t = key ? await env.RESULTS.get(`t:${key}`, "json") : null;
    let ref = key;
    if (!t) {
      t = await runTranscription(env, it.url, key, async () => {});
      ref = t.ref;
    }
    const m = t.meta || {};
    it.ref = ref;
    it.duration = it.duration || m.duration || t.duration || null;
    it.title = it.title || String(m.caption || "").replace(/\s+/g, " ").trim().slice(0, 140);
    if (m.url) it.url = m.url;
    it.words = t.words || 0;
    if (!scan.account && accountKey(m)) {
      scan.account = accountKey(m);
      scan.platform = scan.platform || m.platform;
      scan.username = scan.username || m.username || (m.platform === "tiktok" ? m.uploader : null);
    }
    if (!scan.name && creatorName(m)) scan.name = creatorName(m);
    // Scans judge the first part only (cost); a merged verdict from an earlier full check is used.
    const j = await judgeable(t.text);
    if (!j.text) { it.state = "skipped"; it.note = it.words ? "Too little speech to judge" : "No speech"; return; }
    it.state = "judging";
    await save();
    const whole = j.fullHash && await env.RESULTS.get(`pf:${j.fullHash}`, "json");
    const v = whole || { ...(({ cached, ...x }) => x)(await pangramVerdict(env, j.text, j.hash, j.truncated, scan.admin ? ADMIN : "scan", { scan: true })), ...extent(j) };
    const id = await saveCheck(env, ref, j, v);
    it.verdict = {
      id, headline: v.headline || null, short: v.prediction_short || null,
      ai: v.fraction_ai ?? null, assisted: v.fraction_ai_assisted ?? null, human: v.fraction_human ?? null,
    };
    it.state = "done";
  } catch (e) {
    console.error("scan item", it.url, e.code, e.message);
    it.state = e.code === "no_audio" ? "skipped" : "error";
    it.code = e.code || "internal";
    it.note = e.message || "Something broke on this one.";
    if (SCAN_HALT.has(e.code)) scan.halt = e.message;
  }
}

export class Scans extends DurableObject {
  async fetch(request) {
    const now = Date.now();
    let scan = await this.ctx.storage.get("scan");
    if (request.method === "POST") {
      const init = await request.json();
      if (scan && scan.status !== "error" && !scan.halt && !(init.admin && scan.status === "done")) return Response.json(scan);
      scan = {
        ...init,
        status: init.links ? "running" : "listing",
        items: (init.links || []).map((url) => ({ url, state: "queued" })),
        created: now, updated: now,
      };
      await this.ctx.storage.put("scan", scan);
      await this.ctx.storage.setAlarm(now);
      return Response.json(scan);
    }
    if (!scan) return Response.json({ status: "none" });
    // A scan whose alarm died (a deploy restarts Durable Objects) picks up again when looked at.
    if ((scan.status === "listing" || scan.status === "running") && now - scan.updated > 5 * 60e3) {
      for (const it of scan.items) if (it.state === "fetching" || it.state === "judging") it.state = "queued";
      scan.updated = now;
      await this.ctx.storage.put("scan", scan);
      await this.ctx.storage.setAlarm(now);
    }
    return Response.json(scan);
  }

  async alarm() {
    const scan = await this.ctx.storage.get("scan");
    if (!scan || (scan.status !== "listing" && scan.status !== "running")) return;
    const save = async () => { scan.updated = Date.now(); await this.ctx.storage.put("scan", scan); };
    const beat = setInterval(() => save().catch(() => {}), 30e3);
    const finish = () => {
      scan.items = scan.items.filter((i) => i.state !== "queued");
      scan.status = "done";
      scan.finished = Date.now();
    };
    try {
      if (scan.status === "listing") {
        let posts;
        if (scan.platform === "auto") {
          const r = await resolveHandle(this.env, scan.username, scan.admin);
          if (r.choices) {
            Object.assign(scan, { status: "choose", choices: r.choices });
            await save();
            return;
          }
          scan.platform = r.platform;
          posts = r.posts;
        } else posts = await listProfile(this.env, scan.platform, scan.username, scan.admin);
        if (!scan.name && posts[0]?.name && posts[0].name !== scan.username) scan.name = String(posts[0].name).slice(0, 100);
        const picks = posts
          .filter((p) => !scan.min || !p.duration || p.duration >= scan.min)
          .sort((a, b) => (scan.sort === "top" ? (b.views ?? -1) - (a.views ?? -1) : 0) || (b.timestamp || 0) - (a.timestamp || 0));
        scan.found = posts.length;
        scan.items = picks.slice(0, SCAN_MAX_TRIES).map((p) => ({
          url: p.url, duration: p.duration || null, title: p.title || "", timestamp: p.timestamp || null,
          views: p.views ?? null, state: "queued",
        }));
        if (scan.items.length) scan.status = "running";
        else Object.assign(scan, {
          status: "error", error: "no_videos",
          message: posts.length ? `None of @${scan.username}'s last ${posts.length} videos are ${scan.min} seconds or longer.` : `@${scan.username} has no videos to check.`,
        });
        await save();
        if (scan.status === "running") await this.ctx.storage.setAlarm(Date.now());
        return;
      }
      const judged = () => scan.items.filter((i) => i.state === "done").length;
      const need = SCAN_TARGET - judged();
      const batch = need > 0 ? scan.items.filter((i) => i.state === "queued").slice(0, Math.min(SCAN_PARALLEL, need)) : [];
      if (batch.length) {
        for (const it of batch) it.state = "fetching";
        await save();
        await Promise.all(batch.map((it) => scanItem(this.env, scan, it, save)));
      }
      if (scan.halt || judged() >= SCAN_TARGET || !scan.items.some((i) => i.state === "queued")) finish();
      else await this.ctx.storage.setAlarm(Date.now() + 200);
      await save();
    } catch (e) {
      console.error("scan", scan.id, e);
      Object.assign(scan, { status: "error", error: e.code || "internal", message: e.message || "The scan broke. Try again.", detail: e.detail || String(e).slice(0, 200) });
      await save();
    } finally {
      clearInterval(beat);
    }
  }
}
