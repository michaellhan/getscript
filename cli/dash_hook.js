// Paste into the signed-in Pangram dashboard tab (browser pane, javascript tool) before scanning with
// cli/dash.py (record-then-scan hook). It only listens: it notes each scan the page itself sends and
// the result it gets back, so window.__dump() can hand new results to `dash.py add`. A page reload removes it.
(() => {
  if (window.__pg2) return 'already installed';
  const S = window.__pg2 = {tasks: {}, done: [], dumped: 0, errors: 0};
  const norm = t => t.replace(/\s+/g, ' ').trim();
  const djb2 = t => { let h = 5381; for (let i = 0; i < t.length; i++) h = (h * 33 + t.charCodeAt(i)) >>> 0; return h; };
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); return oo.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (b) {
    const x = this, u = x.__u || '';
    if (/web\.pangram\.com\/api\/classify-text-sliding-window\//.test(u)) x.addEventListener('load', () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch (e) { return; }
      if (x.status >= 400) S.errors++;
      if (/sliding-window\/$/.test(u) && j.task_id) {
        let t = ''; try { t = norm(JSON.parse(b).text); } catch (e) {}
        S.tasks[j.task_id] = {head: t.slice(0, 60), len: t.length, h: djb2(t)};
      }
      for (const k of (j.tasks || [])) if (k.status === 'success' && S.tasks[k.task_id] && !S.tasks[k.task_id].done) {
        const v = k.result.response.overall, m = S.tasks[k.task_id]; m.done = true;
        S.done.push([m.head, m.len, m.h, v.headline, +v.fraction_ai.toFixed(4), +v.fraction_ai_assisted.toFixed(4), +v.fraction_human.toFixed(4)]);
      }
    });
    return os.apply(this, arguments);
  };
  window.__dump = () => { const out = S.done.slice(S.dumped); S.dumped = S.done.length;
    return JSON.stringify({out, credits: (document.body.innerText.match(/(\d+) left/) || [])[1], errors: S.errors}); };
  return 'installed';
})()
