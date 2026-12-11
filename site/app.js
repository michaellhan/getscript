// Script check: link (or file) -> transcript -> Pangram verdict, via /scriptcheck/api (a Cloudflare Worker).
const API = "/scriptcheck/api";
// Owner mode: type the password into the lock in the bottom corner, or open the page once with ?admin=<password>
// (the Worker secret BYPASS_PASSWORD, or ADMIN_TOKEN; ?admin=off to stop). This browser then sends it, which skips the visitor rate limits. The owner's own daily Pangram cap (ADMIN_WORDS_PER_DAY) still applies.
const OWNER_KEY = "scriptcheck-admin";
let owner = (() => {
  const q = new URLSearchParams(location.search), t = q.get("admin");
  try {
    if (t === "off") localStorage.removeItem(OWNER_KEY);
    else if (t) localStorage.setItem(OWNER_KEY, t);
  } catch {}
  if (t !== null) { q.delete("admin"); history.replaceState(null, "", location.pathname + (q.size ? "?" + q : "") + location.hash); }
  try { return localStorage.getItem(OWNER_KEY) || ""; } catch { return ""; }
})();
const $ = (id) => document.getElementById(id);
const form = $("form"), link = $("link"), go = $("go"), drop = $("drop"), bar = $("bar");
let current = null;   // { text, words, meta }
let shareUrl = null;  // the saved-check link (?r=<id>) once a verdict is in
let stepTimer = 0;
let scanMode = false; // the box takes an account (@handle) instead of one video
let scanning = false;
// getscript: /getscript/ is this page with data-mode="script": the transcript first, the AI check
// only on request. On /scriptcheck/ "Get the script without checking" does the same for one link.
const SCRIPT_MODE = document.body.dataset.mode === "script";
let scriptOnly = SCRIPT_MODE;
let stamps = false;  // show [m:ss] before each paragraph (videos with timestamped segments)

/* ---------- small helpers ---------- */

function status(msg, err = false) {
  $("status").textContent = msg || "";
  $("status").className = "status" + (err ? " err" : "");
}

// Ease the hairline toward `to` percent over `secs` seconds (the server gives no real progress).
function progress(to, secs) {
  bar.style.transition = secs ? `width ${secs}s cubic-bezier(0.12, 0.7, 0.3, 1)` : "none";
  bar.style.width = to + "%";
}

function busy(on) {
  document.body.classList.toggle("busy", on);
  go.disabled = on; link.disabled = on;
  go.textContent = on ? (scanning ? "Scanning…" : scriptOnly ? "Getting…" : "Checking…") : (scanMode ? "Scan" : SCRIPT_MODE ? "Get script" : "Check");
  if (on) {
    $("samples").hidden = true; $("study").hidden = true; placeRecent();
    progress(0, 0);
    void bar.offsetWidth; // restart from zero
  } else {
    clearTimeout(stepTimer);
    progress(100, 0.25);
    setTimeout(() => { if (!document.body.classList.contains("busy")) progress(0, 0); }, 450);
  }
}

async function post(path, body, isFile = false) {
  let res;
  try {
    res = await fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": isFile ? "application/octet-stream" : "application/json", ...(owner && { "x-admin-token": owner }) },
      body: isFile ? body : JSON.stringify(body),
    });
  } catch {
    const e = new Error("Couldn't reach the server. Check your connection and try again.");
    e.code = "network"; throw e;
  }
  let data;
  try { data = await res.json(); } catch { data = { error: "network", message: `The server answered ${res.status}. Try again.` }; }
  if (!res.ok) { const e = new Error(data.message || "Something went wrong. Try again."); e.code = data.error; throw e; }
  return data;
}

async function getJSON(path) {
  const res = await fetch(API + path);
  let data;
  try { data = await res.json(); } catch { data = { error: "network", message: `The server answered ${res.status}. Try again.` }; }
  if (!res.ok) { const e = new Error(data.message || "Something went wrong. Try again."); e.code = data.error; throw e; }
  return data;
}

/* ---------- unfinished checks (kept in this browser so a reload doesn't start over) ---------- */

const PENDING_KEY = "scriptcheck:pending";
function loadPending() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY));
    return p && Date.now() - p.at < 24 * 3600e3 ? p : null;
  } catch { return null; }
}
function savePending(patch, fresh = false) {
  const next = { ...(fresh ? {} : loadPending() || {}), ...patch, at: Date.now() };
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(next)); } catch {}
}
function clearPending() {
  try { localStorage.removeItem(PENDING_KEY); } catch {}
  $("resume").hidden = true;
}
const FINAL_ERRORS = new Set(["no_audio", "bad_url", "too_long", "too_big", "empty", "too_short", "pangram_failed"]);

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

function flash(btn, text, back) {
  btn.textContent = text;
  setTimeout(() => (btn.textContent = back), 1600);
}

const pct = (x) => `${Math.round((x || 0) * 100)}%`;
const wordCount = (s) => (s.trim().match(/\S+/g) || []).length;

function fmtDur(s) {
  if (!s) return "";
  s = Math.round(s);
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`;
}

/* ---------- rendering ---------- */

function clearResult() {
  for (const id of ["aiLine", "verdict", "nokey", "note", "key", "checkCaption", "retryVerdict", "acctLink", "account", "scan"]) $(id).hidden = true;
  $("script").hidden = false;
}

function note(head, text) {
  $("noteHead").textContent = head;
  $("noteText").textContent = text;
  $("note").hidden = false;
}

function setMeta(t, label) {
  const m = t.meta || {};
  const box = $("meta");
  box.textContent = "";
  const bits = [];
  if (!label && m.platform === "youtube" && m.title) bits.push(m.title);
  if (label) bits.push(label);
  else if (m.uploader || m.name) {
    const who = creatorLabel(m);
    const key = accountKey(m);
    if (key) {
      const a = document.createElement("a");
      a.href = `?a=${key}`; a.textContent = who; a.title = "See every checked reel from this account";
      bits.push(a);
    } else bits.push(who);
  }
  const d = label ? "" : fmtDur(m.duration || t.duration);
  if (d) bits.push(d);
  bits.push(`${t.words} words`);
  if (!label && m.url) {
    const a = document.createElement("a");
    a.href = m.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = m.platform === "youtube" ? "video ↗" : "post ↗";
    bits.push(a);
  }
  bits.forEach((b, i) => { if (i) box.append(" · "); box.append(b); });
}

function showScript(t) {
  current = t;
  $("result").hidden = false;
  clearResult();
  $("script-h").textContent = "Transcript";
  if (!t.text) {
    $("script").hidden = true;
    note("No speech found", "There are no spoken words in this one to check. It may be music only.");
    return;
  }
  setMeta(t);
  $("tsBtn").hidden = !t.segments?.length;
  $("text").textContent = scriptText(t);
  const cap = (t.meta?.caption || "").trim();
  $("checkCaption").hidden = scriptOnly || wordCount(cap) < 15;
}

// Timestamped segments grouped into paragraphs: a new one after a pause, or once one runs long.
function paragraphs(t) {
  const segs = t.segments || [];
  if (!segs.length) return [{ at: null, text: t.text }];
  const out = [];
  let cur = null, lastAt = -1;
  for (const [at, text] of segs) {
    const len = cur ? cur.text.length : 0;
    const ends = cur && /[.!?…]["”')]?$/.test(cur.text);
    if (!cur || len > 900 || (len > 350 && (ends || at - lastAt > 2.5)) || (len > 150 && ends && at - lastAt > 1.5)) {
      cur = { at, text: text };
      out.push(cur);
    } else cur.text += " " + text;
    lastAt = at;
  }
  return out;
}
const clock = (s) => {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};
function scriptText(t) {
  if (!t?.text) return "";
  return paragraphs(t).map((p) => (stamps && p.at != null ? `[${clock(p.at)}] ` : "") + p.text.replace(/\s+/g, " ").trim()).join("\n\n");
}

function showVerdict(v) {
  $("verdict").hidden = false;
  const tone = toneOf(v.prediction_short, v.headline);
  $("headline").textContent = v.headline || v.prediction_short || "Result";
  $("headline").className = "headline " + tone;
  $("prediction").textContent = v.prediction || "";

  const [ai, as, hu] = [v.fraction_ai, v.fraction_ai_assisted, v.fraction_human];
  for (const id of ["mAi", "mAs", "mHu"]) $(id).style.width = "0";
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("mAi").style.width = pct(ai); $("mAs").style.width = pct(as); $("mHu").style.width = pct(hu);
  }));
  $("pAi").textContent = pct(ai); $("pAs").textContent = pct(as); $("pHu").textContent = pct(hu);
  $("meter").setAttribute("aria-label", `AI ${pct(ai)}, AI-assisted ${pct(as)}, human ${pct(hu)}`);

  if (v.dashboard_link) { $("report").href = v.dashboard_link; $("report").hidden = false; } else $("report").hidden = true;
  const link2 = v.parts?.[1]?.dashboard_link;
  if (link2) { $("report2").href = link2; $("report2").hidden = false; } else $("report2").hidden = true;
  showRest(v);
  $("shareBtn").hidden = !shareUrl;

  // Mark the AI / AI-assisted passages. Offsets index into Pangram's copy of the text.
  const src = v.text || current?.text || "";
  const all = v.windows || [];
  const wins = all.filter((w) => w.label !== "Human Written" && w.end > w.start).sort((a, b) => a.start - b.start);
  const box = $("text");
  box.textContent = "";
  let at = 0;
  const kinds = new Set();
  for (const w of wins) {
    if (w.start < at) continue;
    box.append(src.slice(at, w.start));
    const mk = document.createElement("mark");
    const kind = /assist/i.test(w.label) ? "assisted" : "ai";
    kinds.add(kind);
    mk.className = kind;
    mk.title = `${w.label}${w.confidence ? `, ${w.confidence.toLowerCase()} confidence` : ""}`;
    mk.textContent = src.slice(w.start, w.end);
    box.append(mk);
    at = w.end;
  }
  box.append(src.slice(at));
  // Words Pangram wasn't asked about (a long script's rest, or past the cap) still show, greyed.
  const words = (current?.text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const checked = v.checked_words || wordCount(src);
  if (words.length > checked) {
    const rest = document.createElement("span");
    rest.className = "unchecked";
    rest.title = "Not checked";
    rest.textContent = (src ? " " : "") + words.slice(checked).join(" ");
    box.append(rest);
  }

  // A key only helps when some of the text is marked and some isn't.
  const key = $("key");
  key.textContent = "";
  if (kinds.size && !(wins.length === 1 && all.length === 1)) {
    key.append("Marked as ");
    [...kinds].forEach((k, i) => {
      if (i) key.append(" and ");
      const m = document.createElement("mark");
      m.className = k; m.textContent = k === "ai" ? "AI-generated" : "AI-assisted";
      key.append(m);
    });
    key.append(" by Pangram.");
    key.hidden = false;
  }
}

// How much of a long script was checked, and the button for the rest when it wasn't checked yet.
function showRest(v) {
  const total = v.total_words || 0, checked = v.checked_words || 0, left = v.rest_words || 0;
  const n = (x) => x.toLocaleString();
  $("restLine").hidden = !(total > checked);
  $("restBtn").hidden = !left;
  $("restText").textContent = left
    ? `Checked the first ${n(checked)} of ${n(total)} words.`
    : `Checked the first ${n(checked)} of ${n(total)} words (the most one check covers); the rest is greyed out.`;
}

// Already fully AI or fully human in the first part: the rest is only checked on request.
const decisive = (v) => (v.fraction_ai || 0) >= 0.995 || (v.fraction_human || 0) >= 0.995;

async function checkRest() {
  if (!current?.text) return;
  $("restBtn").hidden = true;
  $("restText").textContent = "Checking the rest of the script…";
  const t = current;
  try {
    const v = await post("/check", { text: t.text, ref: t.ref || null, rest: true });
    if (current === t) showDone(v);  // unless another check started meanwhile
  } catch (e) {
    if (current !== t) return;
    $("restText").textContent = "Couldn't check the rest: " + e.message;
    $("restBtn").hidden = false;
  }
}
$("restBtn").addEventListener("click", checkRest);

/* ---------- the flow ---------- */

async function judge(text) {
  status("Asking Pangram…");
  progress(96, 12);
  try {
    showDone(await post("/check", { text, ref: current?.ref || null }));
  } catch (e) {
    status("");
    if (e.code === "no_key" || e.code === "no_credits") { $("nokey").hidden = false; $("checkCaption").hidden = true; }
    else if (e.code === "too_short") { clearPending(); note("Too short to judge", e.message); }
    else {
      note("Couldn't get a verdict", e.message + (FINAL_ERRORS.has(e.code) ? "" : " The transcript is saved, so trying again only redoes this step."));
      $("retryVerdict").hidden = FINAL_ERRORS.has(e.code);
    }
  }
}

// A verdict in hand, from /check or saved with the post (a link checked before answers at once).
function showDone(v) {
  $("aiLine").hidden = true;
  if (v.id) {
    const url = new URL(location.href);
    url.search = "";
    url.searchParams.set("r", v.id);
    history.replaceState(null, "", url);
    shareUrl = url.href;
    remember(v.id, v, current);
  }
  showVerdict(v);
  offerAccount(current?.meta);
  clearPending();
  status("");
  if (v.rest_words && !decisive(v)) checkRest();
}

async function run(getTranscript) {
  busy(true);
  status("Getting the audio…");
  $("result").hidden = true;
  progress(78, 40);
  stepTimer = setTimeout(() => status("Transcribing…"), 7000);
  try {
    const t = await getTranscript();
    clearTimeout(stepTimer);
    if (scriptOnly) {
      clearPending();
      showScript(t);
      $("aiLine").hidden = !t.text;
      status("");
      return;
    }
    if (t.text) savePending({ ref: t.ref || null, text: t.text, words: t.words, meta: t.meta || {} });
    else clearPending();
    showScript(t);
    if (t.verdict) showDone(t.verdict);
    else if (t.text) await judge(t.text); else status("");
  } catch (e) {
    clearTimeout(stepTimer);
    if (FINAL_ERRORS.has(e.code)) clearPending();
    status(e.message, true);
  } finally {
    busy(false);
  }
}

// A link check is a job on the server: it keeps going if this page closes, and asking again
// (a reload, or the same link pasted later) attaches to it instead of starting over.
const STAGE_TEXT = { fetch: "Getting the audio…", transcribe: "Transcribing…" };
async function transcribeLink(u) {
  let r = await post("/transcribe", { url: u, async: true });
  let misses = 0;
  while (r.status === "working") {
    clearTimeout(stepTimer);
    status(STAGE_TEXT[r.stage] || "Working…");
    if (r.stage === "transcribe") progress(88, 15);
    await new Promise((res) => setTimeout(res, 2000));
    try { r = await getJSON(`/job/${encodeURIComponent(r.job)}`); misses = 0; }
    catch (e) {
      if (e.code === "not_found") throw e;
      if (++misses > 8) throw new Error("Lost touch with the server. Reload the page to pick the check back up.");
    }
  }
  if (r.status === "error") { const e = new Error(r.message || "That check failed. Try again."); e.code = r.error; throw e; }
  return r;
}

function checkLink(u) {
  u = (u || "").trim();
  if (!u) { link.focus(); status("Paste a link to an Instagram reel, TikTok or YouTube video first.", true); return; }
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  link.value = u;
  syncPaste();
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("u", u);
  if (scriptOnly && !SCRIPT_MODE) url.searchParams.set("just", "script");
  history.replaceState(null, "", url);
  shareUrl = null;
  $("resume").hidden = true;
  savePending({ kind: "link", u }, true);
  run(() => transcribeLink(u));
}

/* ---------- wiring ---------- */

form.addEventListener("submit", (e) => { e.preventDefault(); scriptOnly = SCRIPT_MODE; submit(link.value); });
$("getBtn").addEventListener("click", () => { scriptOnly = true; checkLink(link.value); });
$("aiBtn").addEventListener("click", async () => {
  if (!current?.text) return;
  scriptOnly = false;
  $("aiLine").hidden = true;
  if (current.verdict) return showDone(current.verdict);
  savePending({ ref: current.ref || null, text: current.text, words: current.words, meta: current.meta || {}, u: link.value || undefined });
  busy(true);
  progress(60, 0.4);
  await judge(current.text);
  busy(false);
});
$("tsBtn").addEventListener("click", () => {
  stamps = !stamps;
  $("tsBtn").setAttribute("aria-pressed", String(stamps));
  if (current?.text && $("verdict").hidden) $("text").textContent = scriptText(current);
});

// Pasting a reel link into the empty box starts the check straight away.
const looksLikePost = (s) => /^(https?:\/\/)?([\w-]+\.)*(instagram\.com|tiktok\.com|youtube\.com|youtu\.be)\//i.test(s.trim());
link.addEventListener("paste", (e) => {
  const t = (e.clipboardData?.getData("text") || "").trim();
  if (!link.value.trim() && (looksLikePost(t) || (scanMode && t))) { e.preventDefault(); scriptOnly = SCRIPT_MODE; submit(t); }
});

// Drag a link anywhere onto the page.
let dragDepth = 0;
document.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; drop.classList.add("drag"); });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; drop.classList.remove("drag"); } });
document.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0; drop.classList.remove("drag");
  if (document.body.classList.contains("busy")) return;
  const txt = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
  if (txt) submit(txt);
});

// A Paste button inside the empty field, where the browser allows reading the clipboard.
const canPaste = !!navigator.clipboard?.readText;
function syncPaste() { $("pasteBtn").hidden = !canPaste || !!link.value.trim(); }
link.addEventListener("input", () => { syncPaste(); if ($("status").classList.contains("err")) status(""); });
$("pasteBtn").addEventListener("click", async () => {
  try {
    const t = (await navigator.clipboard.readText()).trim();
    if (t) submit(t); else link.focus();
  } catch { link.focus(); }
});
syncPaste();

$("copyBtn").addEventListener("click", async () => {
  if (!current?.text) return;
  // The transcript as shown: paragraphs (and timestamps, if on) before a verdict marks it up.
  const shown = $("verdict").hidden ? scriptText(current) : current.text;
  flash($("copyBtn"), (await copy(shown)) ? "Copied" : "Couldn't copy", "Copy");
});

$("shareBtn").addEventListener("click", async () => {
  if (!shareUrl) return;
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try { await navigator.share({ title: "Script check", url: shareUrl }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  flash($("shareBtn"), (await copy(shareUrl)) ? "Link copied" : "Couldn't copy", "Share this check");
});

$("openPangram").addEventListener("click", async () => {
  const ok = current?.text ? await copy(current.text) : false;
  window.open("https://www.pangram.com/dashboard", "_blank", "noopener");
  $("openPangram").textContent = ok ? "Script copied. Paste it into Pangram" : "Copy the transcript below, then paste it into Pangram";
});

$("checkCaption").addEventListener("click", async () => {
  const cap = (current?.meta?.caption || "").trim();
  if (!cap) return;
  current = { ...current, text: cap, words: wordCount(cap) };
  clearResult();
  $("script-h").textContent = "Caption";
  setMeta(current, "Post caption");
  $("text").textContent = cap;
  busy(true);
  progress(60, 0.4);
  await judge(cap);
  busy(false);
});

$("retryVerdict").addEventListener("click", async () => {
  if (!current?.text) return;
  clearResult();
  busy(true);
  progress(60, 0.4);
  await judge(current.text);
  busy(false);
});

async function resume() {
  const p = loadPending();
  $("resume").hidden = true;
  if (!p) return;
  if (p.text) {
    // Transcript already done: go straight to the verdict.
    if (p.u) { link.value = p.u; syncPaste(); }
    showScript({ text: p.text, words: p.words || wordCount(p.text), meta: p.meta || {}, ref: p.ref });
    busy(true);
    progress(60, 0.4);
    await judge(p.text);
    busy(false);
  } else if (p.kind === "link" && p.u) {
    checkLink(p.u);
  } else {
    clearPending();
    status("That upload didn't finish. Upload the video again.", true);
  }
}
$("resumeBtn").addEventListener("click", resume);

/* ---------- account stats ---------- */

// Same rule as the server: platform + the platform's numeric account id (survives renames).
function accountKey(m) {
  const platform = String(m?.platform || "");
  const handle = String(m?.handle || (platform === "tiktok" ? m?.uploader : "") || "");
  return /^(instagram|tiktok)$/.test(platform) && /^[\w.-]{1,64}$/.test(handle) ? `${platform}/${handle}` : null;
}
const displayName = (a) => a.name || (a.username ? "@" + a.username : "This account");
// A check's creator: the display name when the fetcher sent one ("NASA"), else the @username.
// TikToks checked before `name` existed carry only the @username, in uploader.
function creatorLabel(m) {
  if (m.name) return m.name;
  if (m.platform === "tiktok") return "@" + (m.username || m.uploader);
  return m.uploader || (m.username ? "@" + m.username : "");
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

async function offerAccount(meta) {
  const key = accountKey(meta);
  if (!key) return;
  try {
    const a = await getJSON(`/account/${key}`);
    if (a.totals.reels < 2) return;
    const el = $("acctLink");
    el.href = `?a=${key}`;
    el.textContent = `${displayName(a)}: ${a.totals.reels} reels checked, ${a.totals.ai} flagged AI →`;
    el.hidden = false;
  } catch {}
}

// Go by the headline people see ("AI Detected" can come with prediction_short "Mixed").
function toneOf(short, headline) {
  const h = String(headline || "").toLowerCase();
  if (/human/.test(h)) return "human";
  if (/assist|mixed/.test(h)) return "mixed";
  if (/\bai\b/.test(h)) return "ai";
  short = String(short || "").toLowerCase();
  return short === "ai" ? "ai" : short === "human" ? "human" : short === "mixed" ? "mixed" : "";
}

async function openAccount(key) {
  busy(true);
  status("Loading the account…");
  try {
    const a = await getJSON(`/account/${key.split("/").map(encodeURIComponent).join("/")}`);
    renderAccount(a);
    status("");
  } catch (e) {
    status(e.message, true);
  } finally {
    busy(false);
  }
}

function renderAccount(a) {
  const t = a.totals, n = t.reels;
  $("result").hidden = true;
  $("scan").hidden = true;
  $("account").hidden = false;
  document.title = `${displayName(a)} · Script check`;

  $("acctName").textContent = a.name || displayName(a);
  const meta = $("acctMeta");
  meta.textContent = "";
  const bits = [];
  if (a.username && a.name) bits.push("@" + a.username);
  bits.push(a.platform === "tiktok" ? "TikTok" : "Instagram");
  if (a.profile_url) {
    const l = document.createElement("a");
    l.href = a.profile_url; l.target = "_blank"; l.rel = "noopener"; l.textContent = "profile ↗";
    bits.push(l);
  }
  bits.forEach((b, i) => { if (i) meta.append(" · "); meta.append(b); });

  let head, tone;
  if (t.ai > 0) { head = `${t.ai} of ${plural(n, "reel", "reels")} flagged as AI`; tone = t.ai / n >= 0.5 ? "ai" : "mixed"; }
  else if (t.mixed > 0) { head = `${t.mixed} of ${plural(n, "reel", "reels")} partly AI`; tone = "mixed"; }
  else { head = n === 1 ? "Their one checked reel reads as human" : `All ${n} checked reels read as human`; tone = "human"; }
  $("acctHeadline").textContent = head;
  $("acctHeadline").className = "headline " + tone;
  $("acctLine").textContent = `Across ${plural(n, "checked reel", "checked reels")}, Pangram rated ${pct(t.avg_ai)} of the scripts' writing as AI-generated on average` +
    (t.avg_assisted >= 0.005 ? ` and ${pct(t.avg_assisted)} as AI-assisted.` : ".");

  const share = (k) => (n ? k / n : 0);
  for (const id of ["aAi", "aMx", "aHu"]) $(id).style.width = "0";
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("aAi").style.width = pct(share(t.ai)); $("aMx").style.width = pct(share(t.mixed)); $("aHu").style.width = pct(share(t.human));
  }));
  $("cAi").textContent = t.ai; $("cMx").textContent = t.mixed; $("cHu").textContent = t.human;
  $("acctMeter").setAttribute("aria-label", `${t.ai} AI, ${t.mixed} mixed, ${t.human} human`);

  const ul = $("acctList");
  ul.textContent = "";
  for (const p of a.posts) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = `?r=${p.id}`;
    const tone = toneOf(p.short, p.headline);
    const dot = document.createElement("i"); dot.className = "sw " + (tone || "none");
    const name = document.createElement("span"); name.className = "r-title";
    name.textContent = p.caption || `Reel${p.duration ? ` · ${fmtDur(p.duration)}` : ""}`;
    const verdict = document.createElement("span"); verdict.className = "r-verdict " + tone;
    verdict.textContent = p.headline || p.short || "";
    const score = document.createElement("span"); score.className = "r-when";
    score.textContent = `${pct(p.ai)} AI`;
    link.append(dot, name, verdict, score);
    li.append(link);
    ul.append(li);
  }
}

/* ---------- saved checks ---------- */

const RECENT_KEY = "scriptcheck:recent";
function loadRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
}
function titleFor(t) {
  const m = t?.meta || {};
  if (m.platform === "upload") return m.uploader || "Uploaded video";
  if (m.uploader || m.name) return creatorLabel(m);
  return "Pasted text";
}
function remember(id, v, t) {
  const item = {
    id, at: Date.now(),
    title: titleFor(t) + ($("script-h").textContent === "Caption" ? " (caption)" : ""),
    headline: v.headline || v.prediction_short || "",
    tone: toneOf(v.prediction_short, v.headline),
  };
  const list = [item, ...loadRecent().filter((x) => x.id !== id)].slice(0, 12);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
  renderRecent();
}
function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d} d ago` : new Date(ms).toLocaleDateString();
}
function renderRecent() {
  const list = loadRecent();
  const box = $("recent"), ul = $("recentList");
  ul.textContent = "";
  for (const x of list) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = x.href || `?r=${x.id}`;
    const dot = document.createElement("i");
    dot.className = "sw " + (x.tone || "none");
    const name = document.createElement("span");
    name.className = "r-title"; name.textContent = x.title;
    const verdict = document.createElement("span");
    verdict.className = "r-verdict " + x.tone; verdict.textContent = x.headline;
    const when = document.createElement("span");
    when.className = "r-when"; when.textContent = ago(x.at);
    a.append(dot, name, verdict, when);
    li.append(a);
    ul.append(li);
  }
  box.hidden = list.length === 0;
  const more = $("moreRecent"), extra = list.length - RECENT_SHOWN;
  more.hidden = extra <= 0 || box.classList.contains("open");
  more.textContent = `Show ${extra} more`;
}
// Narrow screens: the list sits right under the form on the landing page (first few, the rest
// behind "Show more") and moves below a result once one is open. Wide screens: it hangs in a
// sticky column beside the page wherever it is in the DOM (see style.css).
const RECENT_SHOWN = 3;
function placeRecent() {
  const box = $("recent");
  if (!$("study").hidden) $("study").before(box);
  else document.querySelector("main").append(box);
}
$("moreRecent").addEventListener("click", () => {
  $("recent").classList.add("open");
  $("moreRecent").hidden = true;
});
$("clearRecent").addEventListener("click", () => {
  try { localStorage.removeItem(RECENT_KEY); } catch {}
  renderRecent();
});

async function openSaved(id) {
  busy(true);
  status("Opening the saved check…");
  try {
    const res = await fetch(`${API}/result/${encodeURIComponent(id)}`);
    const r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.message || "Couldn't open that saved check.");
    const t = { text: r.text, words: wordCount(r.text || ""), meta: r.meta || {}, ref: r.ref };
    shareUrl = location.href;
    showScript(t);
    if (r.kind === "caption") { $("script-h").textContent = "Caption"; setMeta(t, "Post caption"); $("checkCaption").hidden = true; }
    if (r.kind === "text") setMeta(t, "Text");
    if (r.meta?.url) { link.value = r.meta.url; syncPaste(); }
    showVerdict(r.verdict);
    if (r.kind === "transcript") offerAccount(r.meta);
    remember(id, r.verdict, t);
    status("");
  } catch (e) {
    status(e.message, true);
  } finally {
    busy(false);
  }
}

/* ---------- account scans (?s=<id>) ---------- */

// What the box holds decides what happens: an @handle, a profile link or several links scan an
// account; one video link checks that video.
const PROFILE_RE = /^(https?:\/\/)?(www\.|m\.)?(tiktok\.com\/@[\w.]+|instagram\.com\/(?!(p|reels?|tv|stories|explore|share)\/)[\w.]+)\/?([?#].*)?$/i;
function isScanInput(v) {
  v = v.trim();
  if ((v.match(/https?:\/\//gi) || []).length >= 2) return true;
  if (PROFILE_RE.test(v)) return true;
  return /^@[\w.]{1,30}$/.test(v) || (scanMode && /^[\w.]{1,30}$/.test(v));
}

function submit(v) {
  v = (v || "").trim();
  if (v && isScanInput(v)) return startScan(v);
  if (scanMode && !v) { link.focus(); status("Type an @handle, or paste a profile link.", true); return; }
  checkLink(v);
}

function setScanMode(on) {
  scanMode = on;
  $("scanOpts").hidden = !on;
  link.placeholder = on ? "@handle or profile link" : "Paste a reel, TikTok or YouTube link";
  link.setAttribute("aria-label", on ? "Account handle or profile link" : "Reel, TikTok or YouTube link");
  go.textContent = on ? "Scan" : SCRIPT_MODE ? "Get script" : "Check";
  document.body.classList.toggle("scan-mode", on);
  $("tabOne").setAttribute("aria-selected", String(!on));
  $("tabAcct").setAttribute("aria-selected", String(on));
  if ($("status").classList.contains("err")) status("");
}
for (const [id, on] of [["tabOne", false], ["tabAcct", true]]) {
  $(id).addEventListener("click", () => {
    if (on !== scanMode && link.value.trim()) { link.value = ""; syncPaste(); }
    setScanMode(on);
    link.focus();
  });
}

const fmtViews = (n) => n >= 1e6 ? `${+(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M views` : n >= 1e3 ? `${Math.round(n / 1e3)}K views` : `${n} views`;
const SCAN_STATE = { queued: "Waiting", fetching: "Getting the audio…", judging: "Asking Pangram…" };
let scanPoll = 0;

async function startScan(v, platform = "auto") {
  if (!scanMode) setScanMode(true);
  link.value = v; syncPaste();
  $("resume").hidden = true;
  shareUrl = null;
  scanning = true;
  busy(true);
  $("result").hidden = true; $("account").hidden = true;
  status("Starting the scan…");
  progress(8, 4);
  try {
    const s = await post("/scan", { input: v, min: 30, sort: "top", platform });
    followScan(s);
  } catch (e) {
    scanning = false;
    busy(false);
    status(e.message, true);
  }
}

async function openScan(id) {
  setScanMode(true);
  scanning = true;
  busy(true);
  status("Opening the scan…");
  try { followScan(await getJSON(`/scan/${encodeURIComponent(id)}`)); }
  catch (e) { scanning = false; busy(false); status(e.message, true); }
}

// Show the scan and keep it fresh until it's finished. It runs on the server, so closing this page
// loses nothing: opening the same ?s= link later shows where it got to.
function followScan(s) {
  clearTimeout(scanPoll);
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("s", s.id);
  history.replaceState(null, "", url);
  shareUrl = url.href;
  renderScan(s);
  const running = s.status === "listing" || s.status === "running";
  if (running) {
    const r = s.report, tried = s.items.filter((i) => i.state !== "queued" && i.state !== "fetching" && i.state !== "judging").length;
    status(s.status === "listing" ? (s.platform === "auto" ? `Looking for @${s.username} on TikTok and Instagram…` : s.platform === "instagram" ? "Listing their last 50 reels (Instagram takes up to a minute)…" : "Listing their last 50 videos…") : `Checked ${r.n} of ${s.target}${tried > r.n ? ` (${tried - r.n} skipped)` : ""}…`);
    progress(Math.max(10, Math.min(95, 10 + (r.n / s.target) * 85)), 3);
    let misses = 0;
    const tick = async () => {
      try { followScan(await getJSON(`/scan/${encodeURIComponent(s.id)}`)); misses = 0; }
      catch (e) {
        if (++misses > 8) { scanning = false; busy(false); status("Lost touch with the server. Reload to see where the scan got to.", true); return; }
        scanPoll = setTimeout(tick, 4000);
      }
    };
    scanPoll = setTimeout(tick, 2500);
    return;
  }
  scanning = false;
  busy(false);
  status(""); // the scan section itself says how it ended
  if (s.status === "done" && s.report.n) rememberScan(s);
}

function scanWho(s) {
  return s.name || (s.username ? "@" + s.username : "Pasted links");
}

function renderScan(s) {
  const r = s.report;
  const running = s.status === "listing" || s.status === "running";
  $("result").hidden = true; $("account").hidden = true; $("samples").hidden = true; $("study").hidden = true; placeRecent();
  $("scan").hidden = false;
  document.title = `${scanWho(s)} · Script check`;
  $("scanName").textContent = scanWho(s);

  const meta = $("scanMeta");
  meta.textContent = "";
  const bits = [];
  if (s.username && s.name) bits.push("@" + s.username);
  if (s.platform === "tiktok" || s.platform === "instagram") bits.push(s.platform === "tiktok" ? "TikTok" : "Instagram");
  if (s.sort === "top") bits.push(`most viewed of the last ${s.found || 50}`);
  if (s.min) bits.push(s.min >= 60 ? "videos over a minute" : `videos ${s.min}s or longer`);
  bits.push(`scanned ${new Date(s.created).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`);
  if (s.profile_url) {
    const l = document.createElement("a");
    l.href = s.profile_url; l.target = "_blank"; l.rel = "noopener"; l.textContent = "profile ↗";
    bits.push(l);
  }
  bits.forEach((b, i) => { if (i) meta.append(" · "); meta.append(b); });

  const head = $("scanHeadline"), line = $("scanLine");
  $("scanBars").hidden = !r.n;
  const choose = $("scanChoose");
  choose.hidden = s.status !== "choose";
  choose.textContent = "";
  if (s.status === "choose") {
    head.textContent = `Which @${s.username}?`; head.className = "headline quiet";
    line.textContent = `There's an @${s.username} on both TikTok and Instagram, and they may not be the same person. Pick the one you mean.`;
    for (const c of s.choices || []) {
      const b = document.createElement("button");
      b.type = "button";
      const t = document.createElement("b");
      t.textContent = `${c.platform === "tiktok" ? "TikTok" : "Instagram"} · ${c.name || "@" + s.username}`;
      const sub = document.createElement("span");
      sub.textContent = c.latest ? `Latest: ${c.latest}` : `${c.count} recent videos`;
      b.append(t, sub);
      b.addEventListener("click", () => {
        startScan("@" + s.username, c.platform);
      });
      choose.append(b);
    }
  } else if (s.status === "error") {
    head.textContent = "Couldn't scan this account"; head.className = "headline quiet";
    line.textContent = s.message || "";
  } else if (!r.n) {
    head.textContent = running ? "Scanning…" : "Nothing to judge";
    head.className = "headline quiet" + (running ? " wait" : "");
    line.textContent = running
      ? (s.status === "listing" ? "Listing their recent videos." : "Getting each video's audio, transcribing it, then asking Pangram. This takes a few minutes; you can leave and come back to this link.")
      : (s.halt || "None of these videos had enough speech to judge.");
  } else {
    const tone = r.avg_ai >= 0.5 ? "ai" : r.ai || r.mixed || r.avg_ai >= 0.15 ? "mixed" : "human";
    head.textContent = `${pct(r.avg_ai)} AI on average`;
    head.className = "headline " + tone;
    const counts = [r.ai && `${r.ai} flagged as AI`, r.mixed && `${r.mixed} mixed`, r.human && `${r.human} human`].filter(Boolean).join(", ");
    line.textContent = `${running ? "So far, across" : "Across"} ${plural(r.n, "video", "videos")}, Pangram rated ${pct(r.avg_ai)} of the writing AI-generated on average` +
      (r.avg_assisted >= 0.005 ? ` and ${pct(r.avg_assisted)} AI-assisted` : "") + `. ${counts}.` +
      (s.halt ? ` Stopped early: ${s.halt}` : "");
    for (const id of ["sAi", "sAs", "sHu"]) if (!running) $(id).style.width = "0";
    requestAnimationFrame(() => requestAnimationFrame(() => {
      $("sAi").style.width = pct(r.avg_ai); $("sAs").style.width = pct(r.avg_assisted); $("sHu").style.width = pct(r.avg_human);
    }));
    $("sPAi").textContent = pct(r.avg_ai); $("sPAs").textContent = pct(r.avg_assisted); $("sPHu").textContent = pct(r.avg_human);
    $("scanMeter").setAttribute("aria-label", `Average: AI ${pct(r.avg_ai)}, AI-assisted ${pct(r.avg_assisted)}, human ${pct(r.avg_human)}`);
  }

  $("scanShare").hidden = running || !r.n;
  const acct = $("scanAcct");
  acct.hidden = !s.account || running;
  if (s.account) acct.href = `?a=${s.account}`;

  // By length: only worth a table when the videos fall into more than one bucket.
  const lens = r.lengths || [];
  $("scanLengths").hidden = lens.length < 2;
  const tb = $("lenBody");
  tb.textContent = "";
  for (const b of lens) {
    const tr = document.createElement("tr");
    for (const v of [b.label, b.n, pct(b.avg_ai), `${b.ai} of ${b.n}`]) {
      const td = document.createElement("td"); td.textContent = v; tr.append(td);
    }
    tb.append(tr);
  }

  const ul = $("scanList");
  ul.textContent = "";
  for (const it of s.items || []) {
    const li = document.createElement("li");
    const done = it.state === "done" && it.verdict;
    const a = document.createElement("a");
    if (done) a.href = `?r=${it.verdict.id}`;
    else { a.href = it.url; a.target = "_blank"; a.rel = "noopener"; li.className = "pending"; }
    const tone = done ? toneOf(it.verdict.short, it.verdict.headline) : "";
    const dot = document.createElement("i"); dot.className = "sw " + (tone || "none");
    const name = document.createElement("span"); name.className = "r-title";
    name.textContent = it.title || "Video";
    const verdict = document.createElement("span");
    verdict.className = "r-verdict " + (done ? tone : "wait");
    verdict.textContent = done ? it.verdict.headline || it.verdict.short || "" : SCAN_STATE[it.state] || it.note || "Skipped";
    if (!done && it.note) verdict.title = it.note;
    const right = document.createElement("span"); right.className = "r-when";
    right.textContent = done ? `${pct(it.verdict.ai)} AI` : fmtDur(it.duration);
    const tip = [it.views != null && fmtViews(it.views), done && fmtDur(it.duration)].filter(Boolean).join(" · ");
    if (tip) right.title = tip;
    a.append(dot, name, verdict, right);
    li.append(a);
    ul.append(li);
  }
}

$("scanShare").addEventListener("click", async () => {
  if (!shareUrl) return;
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try { await navigator.share({ title: "Script check", url: shareUrl }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  flash($("scanShare"), (await copy(shareUrl)) ? "Link copied" : "Couldn't copy", "Share this scan");
});

function rememberScan(s) {
  const r = s.report;
  const tone = r.avg_ai >= 0.5 ? "ai" : r.ai || r.mixed || r.avg_ai >= 0.15 ? "mixed" : "human";
  const item = { id: "s:" + s.id, href: `?s=${s.id}`, at: Date.now(), title: `${scanWho(s)} (${plural(r.n, "video", "videos")})`,
    headline: `${pct(r.avg_ai)} AI avg`, tone };
  const list = [item, ...loadRecent().filter((x) => x.id !== item.id)].slice(0, 12);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
  renderRecent();
}

/* ---------- sample accounts (landing page only) ---------- */

async function renderSamples() {
  let data;
  try { data = await (await fetch("samples.json?v=1", { cache: "no-cache" })).json(); } catch { return; }
  const list = (data.accounts || []).filter((a) => a.reels > 0)
    .sort((x, y) => y.avg_ai - x.avg_ai || y.ai - x.ai);
  if (!list.length || document.body.classList.contains("busy") || !$("result").hidden || !$("account").hidden || !$("scan").hidden) return;
  const ul = $("sampleList");
  ul.textContent = "";
  for (const a of list) {
    const n = a.reels;
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = `?a=${a.key}`;
    const bar = document.createElement("span");
    bar.className = "mini"; bar.setAttribute("aria-hidden", "true");
    for (const [k, c] of [["ai", a.ai], ["mixed", a.mixed], ["human", a.human]]) {
      if (!c) continue;
      const seg = document.createElement("span");
      seg.className = k; seg.style.width = `${(c / n) * 100}%`;
      bar.append(seg);
    }
    const name = document.createElement("span");
    name.className = "r-title"; name.textContent = a.name || "@" + a.username;
    if (a.username && a.name && a.name !== "@" + a.username) {
      const h = document.createElement("span");
      h.className = "s-handle"; h.textContent = "@" + a.username;
      name.append(h);
    }
    const tone = a.ai / n >= 0.5 ? "ai" : a.ai || a.mixed ? "mixed" : "human";
    const verdict = document.createElement("span");
    verdict.className = "r-verdict " + tone;
    verdict.textContent = a.ai ? `${a.ai} of ${n} AI` : a.mixed ? `${a.mixed} of ${n} mixed` : n === 1 ? "Human" : `All ${n} human`;
    const avg = document.createElement("span");
    avg.className = "r-when"; avg.textContent = `${pct(a.avg_ai)} AI`;
    avg.title = "Average share of the writing Pangram rated AI-generated";
    link.append(bar, name, verdict, avg);
    li.append(link);
    ul.append(li);
  }
  $("samples").hidden = false;
}

renderRecent();
/* ---------- owner lock (bottom corner): a password that skips the visitor rate limits ---------- */

(function ownerLock() {
  const box = document.createElement("div");
  box.className = "owner";
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "owner-btn";
  const pop = document.createElement("form");
  pop.className = "owner-pop"; pop.hidden = true;
  pop.innerHTML = '<input type="password" placeholder="Password" aria-label="Owner password" autocomplete="current-password">'
    + '<button type="submit">Unlock</button><span class="owner-msg" role="status"></span>';
  const input = pop.querySelector("input"), msg = pop.querySelector(".owner-msg");
  const paint = () => {
    btn.textContent = owner ? "Owner mode on" : "Owner";
    btn.title = owner ? "Rate limits are off in this browser. Click to turn off." : "Owner password";
    btn.classList.toggle("on", Boolean(owner));
  };
  btn.addEventListener("click", () => {
    if (owner) {
      try { localStorage.removeItem(OWNER_KEY); } catch {}
      owner = ""; pop.hidden = true; paint(); return;
    }
    pop.hidden = !pop.hidden; msg.textContent = "";
    if (!pop.hidden) input.focus();
  });
  pop.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = input.value.trim();
    if (!pw) return;
    msg.textContent = "…";
    let ok = false;
    try {
      const r = await fetch(API + "/owner", { method: "POST", headers: { "x-admin-token": pw } });
      ok = (await r.json()).ok === true;
    } catch {}
    if (!ok) { msg.textContent = "Wrong password"; input.select(); return; }
    owner = pw;
    try { localStorage.setItem(OWNER_KEY, pw); } catch {}
    input.value = ""; pop.hidden = true; paint();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") pop.hidden = true; });
  paint();
  box.append(pop, btn);
  document.body.append(box);
})();
const params = new URLSearchParams(location.search);
if (params.get("just") === "script") scriptOnly = true;
if (params.get("s")) openScan(params.get("s"));
else if (params.get("a")) openAccount(params.get("a"));
else if (params.get("r")) openSaved(params.get("r"));
else if (params.get("u")) {
  // Reloading a link mid-check: reuse the saved transcript if there is one, else rejoin the job.
  const p = loadPending();
  if (p && p.u === params.get("u") && p.text && !scriptOnly) resume();
  else checkLink(params.get("u"));
} else {
  $("study").hidden = false; placeRecent();
  renderSamples();
  const p = loadPending();
  if (p) {
    $("resumeWhat").textContent = p.text ? (titleFor(p) + "'s check is transcribed but has no verdict yet.")
      : p.kind === "upload" ? "Your upload didn't finish." : "Your last check didn't finish.";
    $("resumeBtn").textContent = p.kind === "upload" && !p.text ? "Dismiss" : "Pick up where you left off";
    $("resume").hidden = false;
  }
}
