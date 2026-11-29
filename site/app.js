// Script check: link (or file) -> transcript -> Pangram verdict, via /scriptcheck/api (a Cloudflare Worker).
const API = "/scriptcheck/api";
const $ = (id) => document.getElementById(id);
const form = $("form"), link = $("link"), go = $("go"), file = $("file"), drop = $("drop"), bar = $("bar");
let current = null;   // { text, words, meta }
let shareUrl = null;  // the saved-check link (?r=<id>) once a verdict is in
let stepTimer = 0;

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
  go.textContent = on ? "Checking…" : "Check";
  if (on) {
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
      headers: { "Content-Type": isFile ? "application/octet-stream" : "application/json" },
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
  for (const id of ["verdict", "nokey", "note", "key", "checkCaption", "retryVerdict"]) $(id).hidden = true;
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
  if (label) bits.push(label);
  else if (m.uploader) {
    const who = m.platform === "tiktok" ? "@" + m.uploader : m.uploader;
    if (m.url) {
      const a = document.createElement("a");
      a.href = m.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = who;
      bits.push(a);
    } else bits.push(who);
  }
  const d = label ? "" : fmtDur(m.duration || t.duration);
  if (d) bits.push(d);
  bits.push(`${t.words} words`);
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
  $("text").textContent = t.text;
  const cap = (t.meta?.caption || "").trim();
  $("checkCaption").hidden = wordCount(cap) < 15;
}

function showVerdict(v) {
  $("verdict").hidden = false;
  const short = (v.prediction_short || "").toLowerCase();
  const tone = short === "ai" ? "ai" : short === "human" ? "human" : short === "mixed" ? "mixed" : "";
  $("headline").textContent = v.headline || v.prediction_short || "Result";
  $("headline").className = "headline " + tone;
  $("prediction").textContent = (v.prediction || "") + (v.truncated ? " Only the first 1,500 words were checked." : "");

  const [ai, as, hu] = [v.fraction_ai, v.fraction_ai_assisted, v.fraction_human];
  for (const id of ["mAi", "mAs", "mHu"]) $(id).style.width = "0";
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("mAi").style.width = pct(ai); $("mAs").style.width = pct(as); $("mHu").style.width = pct(hu);
  }));
  $("pAi").textContent = pct(ai); $("pAs").textContent = pct(as); $("pHu").textContent = pct(hu);
  $("meter").setAttribute("aria-label", `AI ${pct(ai)}, AI-assisted ${pct(as)}, human ${pct(hu)}`);

  if (v.dashboard_link) { $("report").href = v.dashboard_link; $("report").hidden = false; } else $("report").hidden = true;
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

/* ---------- the flow ---------- */

async function judge(text) {
  status("Asking Pangram…");
  progress(96, 12);
  try {
    const v = await post("/check", { text, ref: current?.ref || null });
    if (v.id) {
      const url = new URL(location.href);
      url.search = "";
      url.searchParams.set("r", v.id);
      history.replaceState(null, "", url);
      shareUrl = url.href;
      remember(v.id, v, current);
    }
    showVerdict(v);
    clearPending();
    status("");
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

async function run(getTranscript) {
  busy(true);
  status("Getting the audio…");
  $("result").hidden = true;
  progress(78, 40);
  stepTimer = setTimeout(() => status("Transcribing…"), 7000);
  try {
    const t = await getTranscript();
    clearTimeout(stepTimer);
    if (t.text) savePending({ ref: t.ref || null, text: t.text, words: t.words, meta: t.meta || {} });
    else clearPending();
    showScript(t);
    if (t.text) await judge(t.text); else status("");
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
  if (!u) { link.focus(); status("Paste a link to an Instagram reel or TikTok first.", true); return; }
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  link.value = u;
  syncPaste();
  const url = new URL(location.href);
  url.search = "";
  url.searchParams.set("u", u);
  history.replaceState(null, "", url);
  shareUrl = null;
  $("resume").hidden = true;
  savePending({ kind: "link", u }, true);
  run(() => transcribeLink(u));
}

function checkFile(f) {
  if (!f) return;
  if (f.size > 100 * 1024 * 1024) { status("That file is over 100 MB. Try a shorter clip.", true); return; }
  history.replaceState(null, "", location.pathname);
  shareUrl = null;
  link.value = "";
  syncPaste();
  $("resume").hidden = true;
  savePending({ kind: "upload", name: f.name }, true);
  run(() => post("/upload", f, true).then((t) => ({ ...t, meta: { ...t.meta, uploader: f.name, url: null } })));
}

/* ---------- wiring ---------- */

form.addEventListener("submit", (e) => { e.preventDefault(); checkLink(link.value); });
file.addEventListener("change", () => { checkFile(file.files[0]); file.value = ""; });

// Pasting a reel link into the empty box starts the check straight away.
const looksLikePost = (s) => /^(https?:\/\/)?([\w-]+\.)*(instagram\.com|tiktok\.com)\//i.test(s.trim());
link.addEventListener("paste", (e) => {
  const t = (e.clipboardData?.getData("text") || "").trim();
  if (!link.value.trim() && looksLikePost(t)) { e.preventDefault(); checkLink(t); }
});

// Drag a video (or a link) anywhere onto the page.
let dragDepth = 0;
document.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; drop.classList.add("drag"); });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; drop.classList.remove("drag"); } });
document.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0; drop.classList.remove("drag");
  if (document.body.classList.contains("busy")) return;
  const f = e.dataTransfer.files?.[0];
  if (f) return checkFile(f);
  const txt = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
  if (txt) checkLink(txt);
});

// A Paste button inside the empty field, where the browser allows reading the clipboard.
const canPaste = !!navigator.clipboard?.readText;
function syncPaste() { $("pasteBtn").hidden = !canPaste || !!link.value.trim(); }
link.addEventListener("input", () => { syncPaste(); if ($("status").classList.contains("err")) status(""); });
$("pasteBtn").addEventListener("click", async () => {
  try {
    const t = (await navigator.clipboard.readText()).trim();
    if (t) checkLink(t); else link.focus();
  } catch { link.focus(); }
});
syncPaste();

$("copyBtn").addEventListener("click", async () => {
  if (!current?.text) return;
  flash($("copyBtn"), (await copy(current.text)) ? "Copied" : "Couldn't copy", "Copy");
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

/* ---------- saved checks ---------- */

const RECENT_KEY = "scriptcheck:recent";
function loadRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
}
function titleFor(t) {
  const m = t?.meta || {};
  if (m.platform === "upload") return m.uploader || "Uploaded video";
  if (m.uploader) return m.platform === "tiktok" ? "@" + m.uploader : m.uploader;
  return "Pasted text";
}
function remember(id, v, t) {
  const short = (v.prediction_short || "").toLowerCase();
  const item = {
    id, at: Date.now(),
    title: titleFor(t) + ($("script-h").textContent === "Caption" ? " (caption)" : ""),
    headline: v.headline || v.prediction_short || "",
    tone: short === "ai" ? "ai" : short === "human" ? "human" : short === "mixed" ? "mixed" : "",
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
    a.href = `?r=${x.id}`;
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
}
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
    remember(id, r.verdict, t);
    status("");
  } catch (e) {
    status(e.message, true);
  } finally {
    busy(false);
  }
}

renderRecent();
const params = new URLSearchParams(location.search);
if (params.get("r")) openSaved(params.get("r"));
else if (params.get("u")) {
  // Reloading a link mid-check: reuse the saved transcript if there is one, else rejoin the job.
  const p = loadPending();
  if (p && p.u === params.get("u") && p.text) resume();
  else checkLink(params.get("u"));
} else {
  const p = loadPending();
  if (p) {
    $("resumeWhat").textContent = p.text ? (titleFor(p) + "'s check is transcribed but has no verdict yet.")
      : p.kind === "upload" ? "Your upload didn't finish." : "Your last check didn't finish.";
    $("resumeBtn").textContent = p.kind === "upload" && !p.text ? "Dismiss" : "Pick up where you left off";
    $("resume").hidden = false;
  }
}
