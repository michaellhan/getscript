// The study page: draws the dot field, the over-time and by-views and by-hashtag bars and the known-author tests
// from data.json (written by study/build_page.py).
const $ = (id) => document.getElementById(id);
const pct = (k, n) => `${Math.round((k / n) * 100)}%`;
const views = (v) => v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(v);
const WORD = { a: ["AI-written", "ai"], m: ["Part AI", "mixed"], h: ["Human", "human"] };

function dots(box, list, cls) {
  const frag = document.createDocumentFragment();
  list.forEach((c, i) => {
    const d = document.createElement("i");
    d.className = cls ?? c[0];
    d.style.setProperty("--i", i);
    frag.append(d);
  });
  box.append(frag);
}

function row(label, sub, ai, mixed, n, num, numSub) {
  const li = document.createElement("li");
  const l = document.createElement("span");
  l.className = "b-label"; l.textContent = label;
  if (sub) { const s = document.createElement("small"); s.textContent = sub; l.append(s); }
  const t = document.createElement("span");
  t.className = "track"; t.setAttribute("aria-hidden", "true");
  for (const [k, c] of [["ai", ai], ["mixed", mixed]]) {
    const s = document.createElement("span");
    s.className = k; s.dataset.w = `${(c / n) * 100}%`;
    t.append(s);
  }
  const r = document.createElement("span");
  r.className = "b-num"; r.textContent = num;
  if (numSub) { const s = document.createElement("small"); s.textContent = numSub; r.append(s); }
  li.append(l, t, r);
  return li;
}

async function main() {
  let d;
  try { d = await (await fetch("data.json?v=2")).json(); } catch { return; }

  const field = $("dots");
  dots(field, d.reels);
  const tip = $("dotTip");
  let on = null;
  const show = (el) => {
    if (on) on.classList.remove("on");
    on = el; el.classList.add("on");
    const [lab, tag, v] = d.reels[+el.style.getPropertyValue("--i")];
    const [word, cls] = WORD[lab];
    tip.innerHTML = "";
    const b = document.createElement("b"); b.className = cls; b.textContent = word;
    tip.append(b, ` · #${tag} · ${views(v)} views`);
  };
  field.addEventListener("pointerover", (e) => { if (e.target.tagName === "I") show(e.target); });
  field.addEventListener("click", (e) => { if (e.target.tagName === "I") show(e.target); });

  const trend = $("trend");
  for (const t of d.trend || []) {
    trend.append(row(t.name, t.sub, t.ai, t.mixed, t.n, pct(t.ai, t.n), `${t.ai_ci[0]}–${t.ai_ci[1]}%`));
  }
  const tiers = $("tiers");
  for (const t of d.tiers) {
    tiers.append(row(t.name, `${t.n} reels`, t.ai, t.mixed, t.n, pct(t.ai, t.n), `${t.ai_ci[0]}–${t.ai_ci[1]}%`));
  }
  const tags = $("tags");
  for (const t of d.tags) {
    tags.append(row(`#${t.tag}`, null, t.ai, t.mixed, t.n, `${t.ai} of ${t.n}`, null));
  }

  dots($("humanDots"), Array(d.human_control.n).fill(0), "h");
  dots($("aiDots"), Array(d.ai_control.n).fill(0), "a");

  // One moment: the dots fill in, then the bars grow to their values.
  requestAnimationFrame(() => {
    field.classList.add("live");
    for (const s of document.querySelectorAll(".track span")) s.style.width = s.dataset.w;
  });
}

main();
