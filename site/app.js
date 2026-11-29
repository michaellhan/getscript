// Script check: link (or file) -> transcript -> Pangram verdict, via /scriptcheck/api (a Cloudflare Worker).
const API = "/scriptcheck/api";
const $ = (id) => document.getElementById(id);
const form = $("form"), link = $("link"), go = $("go"), file = $("file"), drop = $("drop");
let current = null; // { text, meta }

function setStep(name, state) {
  const li = document.querySelector(`[data-step="${name}"]`);
  if (li) li.className = state || "";
}
function resetSteps() {
  $("steps").hidden = false;
  for (const li of $("steps").children) li.className = "";
}
function status(msg, err = false) {
  $("status").textContent = msg || "";
  $("status").className = "status" + (err ? " err" : "");
}
function busy(on) {
  go.disabled = on; link.disabled = on;
  go.textContent = on ? "Checking…" : "Check";
}

async function post(path, body, isFile = false) {
  const res = await fetch(API + path, {
    method: "POST",
    headers: isFile ? { "Content-Type": "application/octet-stream" } : { "Content-Type": "application/json" },
    body: isFile ? body : JSON.stringify(body),
  });
  let data;
  try { data = await res.json(); } catch { data = { error: "network", message: `The server answered ${res.status}. Try again.` }; }
  if (!res.ok) { const e = new Error(data.message || "Something went wrong."); e.code = data.error; throw e; }
  return data;
}

function fmtDur(s) {
  if (!s) return "";
  s = Math.round(s);
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`;
}

function showScript(t) {
  current = t;
  $("result").hidden = false;
  $("verdict").hidden = true; $("nokey").hidden = true; $("key").hidden = true;
  const m = t.meta || {};
  const bits = [];
  if (m.uploader) bits.push(m.platform === "tiktok" ? "@" + m.uploader : m.uploader);
  const d = fmtDur(m.duration || t.duration);
  if (d) bits.push(d);
  bits.push(`${t.words} words`);
  $("meta").textContent = bits.join(" · ");
  $("text").textContent = t.text || "No speech found. It may be music only.";
  $("text").className = "text" + (t.text ? "" : " empty");
  const cap = (m.caption || "").trim();
  $("captionBox").hidden = cap.split(/\s+/).length < 15;
  $("caption").textContent = cap;
}

function pct(x) { return `${Math.round((x || 0) * 100)}%`; }

function showVerdict(v) {
  $("verdict").hidden = false;
  const short = (v.prediction_short || "").toLowerCase();
  $("headline").textContent = v.headline || v.prediction_short || "Result";
  $("headline").className = "headline" + (short === "ai" ? " ai" : short === "human" ? " human" : "");
  $("prediction").textContent = (v.prediction || "") + (v.truncated ? " (Only the first 1,500 words were checked.)" : "");
  requestAnimationFrame(() => {
    $("mAi").style.width = pct(v.fraction_ai);
    $("mAs").style.width = pct(v.fraction_ai_assisted);
    $("mHu").style.width = pct(v.fraction_human);
  });
  $("pAi").textContent = pct(v.fraction_ai);
  $("pAs").textContent = pct(v.fraction_ai_assisted);
  $("pHu").textContent = pct(v.fraction_human);
  if (v.dashboard_link) { $("report").href = v.dashboard_link; $("report").hidden = false; } else $("report").hidden = true;

  // Highlight AI / assisted windows. Offsets refer to Pangram's (possibly normalised) copy of the text.
  const src = v.text || current?.text || "";
  const wins = (v.windows || []).filter((w) => w.label !== "Human Written" && w.end > w.start)
    .sort((a, b) => a.start - b.start);
  const box = $("text");
  box.textContent = "";
  let at = 0;
  for (const w of wins) {
    if (w.start < at) continue;
    box.append(src.slice(at, w.start));
    const mk = document.createElement("mark");
    mk.className = /assist/i.test(w.label) ? "assisted" : "ai";
    mk.title = `${w.label}${w.confidence ? `, ${w.confidence.toLowerCase()} confidence` : ""}`;
    mk.textContent = src.slice(w.start, w.end);
    box.append(mk);
    at = w.end;
  }
  box.append(src.slice(at));
  $("key").hidden = wins.length === 0 || wins.length === (v.windows || []).length && wins.length === 1;
}

async function judge(text) {
  setStep("judge", "on");
  status("Asking Pangram…");
  try {
    const v = await post("/check", { text });
    setStep("judge", "done");
    showVerdict(v);
    status(v.cached ? "Done (checked before, so this is the saved result)." : "Done.");
  } catch (e) {
    if (e.code === "no_key" || e.code === "no_credits") {
      setStep("judge", "skip");
      $("nokey").hidden = false;
      status(e.code === "no_credits" ? "The Pangram account is out of credits, so check it on pangram.com instead." : "");
    } else if (e.code === "too_short") {
      setStep("judge", "skip");
      status(e.message, true);
    } else {
      setStep("judge", "");
      status(e.message, true);
    }
  }
}

async function run(getTranscript) {
  busy(true); resetSteps(); status("");
  $("result").hidden = true;
  setStep("fetch", "on");
  // The server does fetch + transcribe in one call; move the indicator along on a timer.
  const t1 = setTimeout(() => { setStep("fetch", "done"); setStep("listen", "on"); status("Transcribing…"); }, 6000);
  status("Getting the audio (the first check after a quiet spell takes a few extra seconds)…");
  try {
    const t = await getTranscript();
    clearTimeout(t1);
    setStep("fetch", "done"); setStep("listen", "done");
    showScript(t);
    if (t.text) await judge(t.text); else { setStep("judge", "skip"); status(""); }
  } catch (e) {
    clearTimeout(t1);
    for (const li of $("steps").children) if (li.className === "on") li.className = "";
    status(e.message, true);
  } finally {
    busy(false);
  }
}

function checkLink(u) {
  u = (u || "").trim();
  if (!u) return;
  if (!/^https?:\/\//.test(u)) u = "https://" + u;
  link.value = u;
  const share = new URL(location.href);
  share.searchParams.set("u", u);
  history.replaceState(null, "", share);
  run(() => post("/transcribe", { url: u }));
}

function checkFile(f) {
  if (!f) return;
  if (f.size > 100 * 1024 * 1024) { status("That file is over 100 MB.", true); return; }
  history.replaceState(null, "", location.pathname);
  run(() => post("/upload", f, true).then((t) => ({ ...t, meta: { ...t.meta, uploader: f.name } })));
}

form.addEventListener("submit", (e) => { e.preventDefault(); checkLink(link.value); });
file.addEventListener("change", () => checkFile(file.files[0]));

for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("drag"); });
for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("drag"); });
drop.addEventListener("drop", (e) => {
  const f = e.dataTransfer.files?.[0];
  if (f) return checkFile(f);
  const txt = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
  if (txt) checkLink(txt);
});

if (navigator.clipboard?.readText) {
  $("pasteBtn").hidden = false;
  $("pasteBtn").addEventListener("click", async () => {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (t) checkLink(t);
    } catch { link.focus(); }
  });
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
$("copyBtn").addEventListener("click", async () => {
  if (!current?.text) return;
  $("copyBtn").textContent = (await copy(current.text)) ? "Copied" : "Copy failed";
  setTimeout(() => ($("copyBtn").textContent = "Copy"), 1500);
});
$("openPangram").addEventListener("click", async () => {
  if (current?.text) await copy(current.text);
  window.open("https://www.pangram.com/dashboard", "_blank", "noopener");
  status("The script is on your clipboard. Paste it into Pangram's box.");
});
$("checkCaption").addEventListener("click", () => {
  const cap = $("caption").textContent;
  if (!cap) return;
  current = { ...current, text: cap, words: cap.split(/\s+/).length };
  $("text").textContent = cap; $("text").className = "text";
  $("meta").textContent = `Caption · ${current.words} words`;
  $("captionBox").open = false;
  resetSteps(); setStep("fetch", "skip"); setStep("listen", "skip");
  judge(cap);
});

const shared = new URLSearchParams(location.search).get("u");
if (shared) checkLink(shared);
