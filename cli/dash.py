#!/usr/bin/env python3
"""Pangram checks through the web dashboard, for when the API has no credits (record-then-scan method).

The dashboard (www.pangram.com, signed in, in Claude's browser pane) scans from the plan's separate web
pool, 1 credit per 100 words, with the same Pangram model as the API. Nothing here calls the dashboard:

  1. aicheck --dash (or any aicheck run that gets a 402), and study.py check --dash, queue each text they
     can't judge in cli/dash/queue.json, and use a dashboard result instead once one exists for it.
  2. Paste cli/dash_hook.js into the dashboard tab (javascript tool). It only listens to the page's own
     scan requests and keeps each result with a hash of the text that was scanned.
  3. `dash.py next [K]` prints the browser-pane actions (browser_batch) that type the next K queued texts
     into the dashboard and finally read the hook's results. Check the click coordinates with one
     screenshot first; they assume the dashboard filling an 800x600 pane.
  4. `dash.py add '<window.__dump() output>'` stores the results in cli/dash/scans.json and drops them
     from the queue. Re-run the aicheck / study.py command to use them.

`dash.py status` shows what's queued and scanned.
"""
import hashlib
import json
import re
import sys
import time
from pathlib import Path

DIR = Path(__file__).resolve().parent / "dash"
QUEUE = DIR / "queue.json"   # texts waiting for a dashboard scan (gitignored: holds transcripts)
SCANS = DIR / "scans.json"   # sha256(normalized text) -> dashboard verdict (no text)
NEW, BOX, CHECK = [188, 20], [490, 340], [680, 535]  # new check, text box, "Check for AI" (800x600 frame)


def norm(t):
    return re.sub(r"\s+", " ", t).strip()


def sha(t):
    return hashlib.sha256(norm(t).encode()).hexdigest()


def djb2(t):
    """The hash dash_hook.js takes of the normalized text the page sends (UTF-16 code units)."""
    h, b = 5381, norm(t).encode("utf-16-le")
    for i in range(0, len(b), 2):
        h = (h * 33 + b[i] + 256 * b[i + 1]) & 0xFFFFFFFF
    return h


def _load(p, empty):
    return json.loads(p.read_text()) if p.exists() else empty


def _save(p, data):
    DIR.mkdir(exist_ok=True)
    p.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")


def lookup(text):
    """The dashboard verdict for this text, shaped like the API's (headline, fraction_*), or None."""
    return _load(SCANS, {}).get(sha(text))


def enqueue(text, source):
    """Queue a text for a dashboard scan (once). Returns how many texts are queued."""
    q = _load(QUEUE, [])
    h = sha(text)
    if h not in {x["sha"] for x in q} and h not in _load(SCANS, {}):
        q.append({"sha": h, "text": norm(text), "words": len(text.split()), "from": source})
        _save(QUEUE, q)
    return len(q)


def credits(words):
    return max(1, -(-words // 100))


def cmd_next(k):
    q = _load(QUEUE, [])[:k]
    acts = []
    for t in q:
        acts += [
            {"name": "computer", "input": {"action": "left_click", "coordinate": NEW, "action_summary": "Opens a new Pangram check"}},
            {"name": "computer", "input": {"action": "wait", "duration": 2}},
            # the new-check view sometimes opens scrolled down, and then the clicks miss the box
            {"name": "computer", "input": {"action": "scroll", "coordinate": [400, 300], "scroll_direction": "up", "scroll_amount": 10}},
            {"name": "computer", "input": {"action": "left_click", "coordinate": BOX, "action_summary": "Focuses the text box"}},
            {"name": "computer", "input": {"action": "type", "text": t["text"], "action_summary": "Types a transcript into the Pangram text box"}},
            {"name": "computer", "input": {"action": "left_click", "coordinate": CHECK, "action_summary": "Clicks Check for AI"}},
            {"name": "computer", "input": {"action": "wait", "duration": min(10, 5 + t["words"] // 40)}},
        ]
    acts.append({"name": "javascript_tool", "input": {"action": "javascript_exec", "text": "window.__dump()"}})
    print(f"# {len(_load(QUEUE, []))} queued, {len(q)} in this batch, "
          f"{sum(credits(t['words']) for t in q)} credits", file=sys.stderr)
    print(json.dumps(acts, ensure_ascii=False))


def cmd_add(dump):
    d = json.loads(dump)
    q, scans = _load(QUEUE, []), _load(SCANS, {})
    by_h = {djb2(t["text"]): t for t in q}
    got, unknown = 0, 0
    for head, length, h, headline, ai, assisted, human in d.get("out", []):
        t = by_h.get(h)
        if not t:
            unknown += 1
            continue
        scans[t["sha"]] = {"headline": headline, "prediction_short": headline, "fraction_ai": ai,
                           "fraction_ai_assisted": assisted, "fraction_human": human, "words": t["words"],
                           "from": t["from"], "source": "dashboard", "at": time.strftime("%Y-%m-%d %H:%M")}
        got += 1
    q = [t for t in q if t["sha"] not in scans]
    _save(SCANS, scans)
    _save(QUEUE, q)
    print(f"stored {got}, {unknown} not in the queue, {len(q)} still queued; "
          f"dashboard credits left: {d.get('credits')}, page errors: {d.get('errors')}")


def cmd_status():
    q, scans = _load(QUEUE, []), _load(SCANS, {})
    print(f"{len(q)} queued ({sum(credits(t['words']) for t in q)} credits), {len(scans)} scanned")
    for t in q:
        print(f"  queued  {t['words']:4d}w  {t['from']}  {t['text'][:60]}")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["next"]:
        cmd_next(int(a[1]) if len(a) > 1 else 5)
    elif a[:1] == ["add"] and len(a) == 2:
        cmd_add(a[1])
    elif a[:1] == ["status"]:
        cmd_status()
    else:
        sys.exit(__doc__)
