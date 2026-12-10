// The study page: draws the trend line, the dot field, the views strip, the format small multiples, the hashtag heat grid and the
// known-author tests from data.json (written by study/build_page.py). Plain SVG, no library.
const $ = (id) => document.getElementById(id);
const NS = "http://www.w3.org/2000/svg";
const pct = (k, n) => Math.round((k / n) * 100);
const fmtViews = (v) => v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(v);
const WORD = { a: ["AI-written", "ai"], m: ["Part AI", "mixed"], h: ["Human", "human"] };

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.append(n);
  return n;
}

// ---------- one tooltip for every chart ----------
const tip = $("tip");
let tipFor = null;
function showTip(target, html) {
  tipFor = target;
  tip.innerHTML = html;
  tip.hidden = false;
  const r = target.getBoundingClientRect();
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = r.left + r.width / 2 - w / 2;
  x = Math.max(8, Math.min(x, document.documentElement.clientWidth - w - 8));
  let y = r.top - h - 10;
  if (y < 8) y = r.bottom + 10;
  tip.style.transform = `translate(${Math.round(x + scrollX)}px, ${Math.round(y + scrollY)}px)`;
}
function hideTip() { tip.hidden = true; tipFor = null; }
function hover(root, selector, html) {
  const on = (e) => {
    const t = e.target.closest(selector);
    if (t && root.contains(t)) showTip(t, html(t));
  };
  root.addEventListener("pointerover", on);
  root.addEventListener("click", on);
  root.addEventListener("pointerleave", hideTip);
}
addEventListener("scroll", () => { if (tipFor) hideTip(); }, { passive: true });

// ---------- trend: a line with its 95% band ----------
function trend(box, rows) {
  box.textContent = "";
  const W = Math.max(box.clientWidth, 280), narrow = W < 520;
  const H = narrow ? 250 : 300, L = 38, R = 20, T = 26, B = 46;
  const labels = narrow ? ["Before", "2023", "2024", "2025", "H1 ’26", "Now"]
                        : ["Before ChatGPT", "2023", "2024", "2025", "H1 2026", "Now"];
  const max = 40;
  const x = (i) => L + (i * (W - L - R)) / (rows.length - 1);
  const y = (p) => T + (1 - p / max) * (H - T - B);
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "svg" }, box);
  for (const g of [0, 10, 20, 30, 40]) {
    el("line", { x1: L, x2: W - R, y1: y(g), y2: y(g), class: "grid" }, svg);
    el("text", { x: L - 10, y: y(g) + 4, class: "tick", "text-anchor": "end" }, svg).textContent = `${g}%`;
  }
  // ChatGPT's launch sits between the first two points.
  const cx = (x(0) + x(1)) / 2;
  el("line", { x1: cx, x2: cx, y1: T - 6, y2: H - B, class: "marker" }, svg);
  el("text", { x: cx + 6, y: T + 2, class: "tick" }, svg).textContent = narrow ? "ChatGPT" : "ChatGPT, Nov 2022";

  const band = rows.map((r, i) => [x(i), y(r.ai_ci[1])]).concat(rows.map((r, i) => [x(i), y(r.ai_ci[0])]).reverse());
  el("path", { d: "M" + band.map((p) => p.join(",")).join("L") + "Z", class: "band" }, svg);
  const line = el("path", { d: "M" + rows.map((r, i) => `${x(i)},${y(pct(r.ai, r.n))}`).join("L"), class: "line" }, svg);
  const len = line.getTotalLength();
  line.style.strokeDasharray = len;
  line.style.strokeDashoffset = len;

  rows.forEach((r, i) => {
    const p = pct(r.ai, r.n);
    const g = el("g", { class: "pt", tabindex: 0, "data-i": i }, svg);
    el("rect", { x: x(i) - 24, y: T - 10, width: 48, height: H - T - B + 10, class: "hit" }, g);
    el("circle", { cx: x(i), cy: y(p), r: i === rows.length - 1 ? 6 : 4.5, class: "dot" }, g);
    const edge = i === 0 ? "start" : i === rows.length - 1 ? "end" : "middle";
    el("text", { x: x(i) + (i === 0 ? -8 : i === rows.length - 1 ? 8 : 0), y: H - B + 24, class: "xl", "text-anchor": edge }, svg).textContent = labels[i];
    if (i === 0 || i === rows.length - 1) {
      el("text", { x: x(i), y: y(p) - 14, class: "val", "text-anchor": i === 0 ? "start" : "end",
                   dx: i === 0 ? -4 : 6 }, svg).textContent = `${p}%`;
    }
  });
  hover(svg, ".pt", (g) => {
    const r = rows[+g.dataset.i];
    return `<b>${labels[+g.dataset.i]}</b> ${pct(r.ai, r.n)}% AI-written<br><span>${r.ai} of ${r.n} reels · range ${r.ai_ci[0]}–${r.ai_ci[1]}%</span>`;
  });
  svg.addEventListener("focusin", (e) => { const g = e.target.closest(".pt"); if (g) g.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); });
  return line;
}

// ---------- the 541 dots ----------
function field(box, reels) {
  const frag = document.createDocumentFragment();
  reels.forEach((c, i) => {
    const d = document.createElement("i");
    d.className = c[0];
    d.dataset.i = i;
    frag.append(d);
  });
  box.append(frag);
  hover(box, "i", (d) => {
    const [lab, tag, v] = reels[+d.dataset.i];
    const [word, cls] = WORD[lab];
    return `<b class="${cls}">${word}</b> #${tag}<br><span>${fmtViews(v)} views</span>`;
  });
}

// ---------- views: a strip on a log axis, tiers marked ----------
function views(box, reels, tiers) {
  box.textContent = "";
  const W = Math.max(box.clientWidth, 280), narrow = W < 520;
  const H = narrow ? 210 : 230, L = 4, R = 4, T = 54, B = 34;
  const lo = Math.log10(1e4), hi = Math.log10(5e7);
  const x = (v) => L + ((Math.log10(Math.max(v, 1e4)) - lo) / (hi - lo)) * (W - L - R);
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "svg" }, box);
  // tier bands with their share on top
  const edges = [[1e4, 1e5], [1e5, 1e6], [1e6, 5e7]];
  tiers.forEach((t, i) => {
    const [a, b] = edges[i];
    if (i) el("line", { x1: x(a), x2: x(a), y1: 20, y2: H - B, class: "grid" }, svg);
    const mid = (x(a) + x(b)) / 2;
    el("text", { x: mid, y: 24, class: "big", "text-anchor": "middle" }, svg).textContent = `${pct(t.ai, t.n)}%`;
    el("text", { x: mid, y: 42, class: "tick", "text-anchor": "middle" }, svg).textContent = narrow ? `${t.n} reels` : `AI-written · ${t.n} reels`;
  });
  for (const [v, s] of [[1e4, "10k"], [1e5, "100k"], [1e6, "1M"], [1e7, "10M"]]) {
    el("text", { x: x(v) + (v === 1e4 ? 2 : 0), y: H - 10, class: "tick", "text-anchor": v === 1e4 ? "start" : "middle" }, svg).textContent = s;
  }
  el("line", { x1: L, x2: W - R, y1: H - B, y2: H - B, class: "axis" }, svg);
  // deterministic jitter; human dots first so the AI ones sit on top
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const order = reels.map((r, i) => i).sort((a, b) => (reels[a][0] === "h" ? -1 : 0) - (reels[b][0] === "h" ? -1 : 0));
  const g = el("g", {}, svg);
  for (const i of order) {
    const [lab, , v] = reels[i];
    el("circle", { cx: x(v), cy: T + 8 + rand() * (H - T - B - 16), r: 3.6, class: `s ${lab}`, "data-i": i }, g);
  }
  hover(g, "circle", (c) => {
    const [lab, tag, v] = reels[+c.dataset.i];
    const [word, cls] = WORD[lab];
    return `<b class="${cls}">${word}</b> #${tag}<br><span>${fmtViews(v)} views</span>`;
  });
}

// ---------- formats: small multiples, one dot per reel ----------
function formats(box, rows) {
  for (const f of rows) {
    const div = document.createElement("div");
    div.className = "fmt";
    const head = document.createElement("div");
    head.className = "f-head";
    const name = document.createElement("span");
    name.className = "f-name"; name.textContent = f.name;
    const num = document.createElement("span");
    num.className = "f-num"; num.textContent = `${pct(f.ai, f.n)}%`;
    head.append(name, num);
    const dots = document.createElement("div");
    dots.className = "dots tiny";
    dots.setAttribute("role", "img");
    dots.setAttribute("aria-label", `${f.name}: ${f.ai} of ${f.n} AI-written, ${f.mixed} part AI.`);
    for (const c of f.dots) { const d = document.createElement("i"); d.className = c; dots.append(d); }
    const sub = document.createElement("p");
    sub.className = "f-sub";
    sub.textContent = `${f.n} reels · range ${f.ai_ci[0]}–${f.ai_ci[1]}%`;
    div.title = f.tags.map((t) => "#" + t).join(" ");
    div.append(head, dots, sub);
    box.append(div);
  }
}

// ---------- hashtags: a heat grid, one hue, darker = more AI ----------
function heat(box, tags) {
  for (const t of tags) {
    const li = document.createElement("li");
    const share = t.ai / t.n;
    li.style.setProperty("--heat", `${Math.round(Math.min(share / 0.8, 1) * 62)}%`);
    li.tabIndex = 0;
    const name = document.createElement("span");
    name.className = "h-tag"; name.textContent = `#${t.tag}`;
    const num = document.createElement("span");
    num.className = "h-num"; num.textContent = `${pct(t.ai, t.n)}%`;
    const rng = document.createElement("span");
    rng.className = "h-rng"; rng.textContent = `${t.ai_ci[0]}–${t.ai_ci[1]}% · ${t.n}`;
    const row = document.createElement("span");
    row.className = "h-row"; row.append(num, rng);
    li.append(name, row);
    li.dataset.tip = `<b>#${t.tag}</b> ${t.ai} of ${t.n} AI-written${t.mixed ? `, ${t.mixed} part AI` : ""}`;
    box.append(li);
  }
  hover(box, "li", (li) => li.dataset.tip);
  box.addEventListener("focusin", (e) => { if (e.target.dataset.tip) showTip(e.target, e.target.dataset.tip); });
  box.addEventListener("focusout", hideTip);
}

function waffle(box, n, cls) {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < n; i++) { const d = document.createElement("i"); d.className = cls; frag.append(d); }
  box.append(frag);
}

async function main() {
  let d;
  try { d = await (await fetch("data.json?v=4")).json(); } catch { return; }
  let line = trend($("trend"), d.trend);
  field($("dots"), d.reels);
  views($("views"), d.reels, d.tiers);
  // Charts draw at their real pixel width, so text stays legible on a phone; redraw when that changes.
  let lastW = $("trend").clientWidth, t;
  addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if ($("trend").clientWidth === lastW) return;
      lastW = $("trend").clientWidth;
      line = trend($("trend"), d.trend);
      line.style.strokeDashoffset = 0;
      views($("views"), d.reels, d.tiers);
    }, 150);
  });
  formats($("formats"), d.formats);
  heat($("tags"), d.tags);
  waffle($("humanDots"), d.human_control.n, "h");
  waffle($("aiDots"), d.ai_control.n, "a");

  // The one moment: the trend line draws itself once it's on screen.
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce || !("IntersectionObserver" in window)) { line.style.strokeDashoffset = 0; return; }
  const io = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) { line.classList.add("draw"); line.style.strokeDashoffset = 0; io.disconnect(); }
  }, { threshold: 0.4 });
  io.observe($("trend"));
}

main();
