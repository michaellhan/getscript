#!/usr/bin/env python3
"""study: run a batch of reels through scriptcheck for the "how many reel scripts are AI-written" study.

  study.py fetch ITEMS.jsonl          download audio only (light; no Whisper)
  study.py transcribe ITEMS.jsonl     transcribe every item, downloading any not fetched yet (free Whisper,
                                      on the Mac mini via cli/remote_whisper.py; here under `heavy` if it's away)
  study.py check [--max-dollars 10]   send transcripts to Pangram's bulk API (costs money; 20% off);
                                      --max-dollars counts everything in checks.jsonl, not just this run
  study.py report                     print rates by group and category

ITEMS.jsonl has one object per line: {"id", "group", "category", "url"} or {..., "audio": "path"}.
group is what the item is for: "human_baseline" (posted before ChatGPT), "ai_synthetic" (AI-written,
read aloud), "current" (the actual sample).

Only the first WORDS_SENT words of each script go to Pangram, which caps the price per check, and
scripts under MIN_WORDS are skipped (too short to judge). Checks call Pangram directly with the key in
~/.config/aicheck/pangram_key (or PANGRAM_API_KEY), each with a public Pangram report link.
Everything lands in study/data/: transcripts.jsonl, checks.jsonl. Re-running skips finished items.
"""
import argparse
import json
import math
import random
import sys
import tempfile
import time
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import aicheck  # noqa: E402  download_audio, transcribe_inprocess, pangram_key, pangram_check

DATA = HERE.parent / "study" / "data"
TRANSCRIPTS = DATA / "transcripts.jsonl"
CHECKS = DATA / "checks.jsonl"
MIN_WORDS = 80
WORDS_SENT = 150
DOLLARS_PER_100_WORDS = 0.05
BULK_DISCOUNT = 0.8  # Pangram's bulk text API: 20% off the per-word price
BULK_UNITS = 1000    # per bulk request: one unit per started 1,000-word block per item, min one per item


def log(msg):
    print(f"· {msg}", file=sys.stderr, flush=True)


def load(path):
    if not path.exists():
        return []
    return [json.loads(l) for l in path.read_text().splitlines() if l.strip()]


def append(path, row):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a") as f:
        f.write(json.dumps(row) + "\n")


# ---------- fetch (download only: light, no Whisper) ----------

AUDIO = DATA / "audio"


def cmd_fetch(args):
    """Download each item's audio, skipping posts under --min-views (yt-dlp --match-filter, nothing downloaded)."""
    import subprocess
    AUDIO.mkdir(parents=True, exist_ok=True)
    todo = [i for i in load(Path(args.items)) if i.get("url")
            and not list(AUDIO.glob(f"{i['id']}.*"))]
    log(f"{len(todo)} to download (min views {args.min_views:,})")
    for n, item in enumerate(todo, 1):
        with tempfile.TemporaryDirectory(prefix="study-") as tmp:
            cmd = ["yt-dlp", "--no-playlist", "--no-warnings", "-q", "-f", "bestaudio/best[acodec!=none]",
                   "-x", "--audio-format", "m4a", "-o", str(Path(tmp) / "audio.%(ext)s"),
                   "--print-json", "--no-simulate"]
            if args.min_views:
                cmd += ["--match-filter", f"view_count>={args.min_views}"]
            if args.cookies:
                cmd += ["--cookies-from-browser", args.cookies]
            p = subprocess.run(cmd + [item["url"]], capture_output=True, text=True, timeout=300)
            meta = next((json.loads(l) for l in p.stdout.splitlines() if l.startswith("{")), None)
            files = sorted(Path(tmp).glob("audio.*"))
            if p.returncode == 0 and meta is None:
                (AUDIO / f"{item['id']}.lowviews").write_text("")
                log(f"[{n}/{len(todo)}] {item['id']}: under {args.min_views:,} views, skipped")
            elif not files or meta is None:
                (AUDIO / f"{item['id']}.failed").write_text((p.stderr or "")[-300:])
                log(f"[{n}/{len(todo)}] {item['id']}: download failed")
            else:
                files[0].replace(AUDIO / f"{item['id']}{files[0].suffix}")
                keep = {k: meta.get(k) for k in ("uploader", "channel", "upload_date", "duration", "view_count")}
                (AUDIO / f"{item['id']}.json").write_text(json.dumps(keep))
                log(f"[{n}/{len(todo)}] {item['id']}: {keep.get('duration')}s, {keep.get('view_count')} views")
        time.sleep(random.uniform(1.5, 4))  # be gentle with the platform


# ---------- transcribe ----------

def cmd_transcribe(args):
    items = load(Path(args.items))
    done = {r["id"] for r in load(TRANSCRIPTS)}
    todo = [i for i in items if i["id"] not in done]
    log(f"{len(todo)} to transcribe ({len(done)} already done)")
    if not todo:
        return
    # Whisper runs on the Mac mini (cli/remote_whisper.py), model loaded once for the batch; locally if it's away.
    import remote_whisper
    worker = remote_whisper.Worker(aicheck.WHISPER_MODEL, heavy=True).start()
    if not worker and args.remote_only:
        sys.exit("Mac mini not reachable and --remote-only is set: not transcribing here")

    def tx(audio):
        nonlocal worker
        if worker:
            try:
                return worker.transcribe(audio)
            except OSError as e:
                worker.close()
                worker = None
                if args.remote_only:
                    raise SystemExit(f"{e}; stopping (--remote-only)")
                log(f"{e}; transcribing the rest here")
        return aicheck.transcribe_inprocess(audio)

    try:
        _transcribe_items(todo, args, tx)
    finally:
        if worker:
            worker.close()


def _transcribe_items(todo, args, tx):
    import subprocess

    def trimmed(src, tmp):
        """First --max-seconds of the audio as small 16 kHz mono MP3 (only the first 150 words get checked)."""
        if not args.max_seconds:
            return src
        dst = Path(tmp) / "clip.mp3"
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", str(src), "-t", str(args.max_seconds),
                        "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", str(dst)], check=True, timeout=120)
        return dst

    for n, item in enumerate(todo, 1):
        row = {k: item[k] for k in ("id", "group", "category") if k in item}
        row.update({k: item[k] for k in ("url", "note") if k in item})
        local = [p for p in AUDIO.glob(f"{item['id']}.*") if p.suffix not in (".json", ".failed", ".lowviews")]
        if list(AUDIO.glob(f"{item['id']}.lowviews")):
            continue  # under the view floor: not part of the sample
        try:
            if list(AUDIO.glob(f"{item['id']}.failed")):
                raise SystemExit
            if local:  # fetched earlier by `study.py fetch`
                meta = json.loads((AUDIO / f"{item['id']}.json").read_text())
                row.update(uploader=meta.get("uploader") or meta.get("channel"),
                           upload_date=meta.get("upload_date"), duration=meta.get("duration"),
                           views=meta.get("view_count"))
                with tempfile.TemporaryDirectory(prefix="study-") as tmp:
                    t = tx(trimmed(local[0], tmp))
                if args.max_seconds:
                    row["clipped_to"] = args.max_seconds
            elif item.get("audio"):
                t = tx(item["audio"])
            else:
                with tempfile.TemporaryDirectory(prefix="study-") as tmp:
                    audio, meta = aicheck.download_audio(item["url"], tmp, args.cookies)
                    row.update(uploader=meta.get("uploader") or meta.get("channel"),
                               upload_date=meta.get("upload_date"), duration=meta.get("duration"),
                               views=meta.get("view_count"))
                    t = tx(audio)
                time.sleep(random.uniform(2, 5))  # be gentle with the platform
            row.update(text=t["text"], language=t.get("language"), words=len(t["text"].split()))
        except SystemExit:  # aicheck.die() on a failed download
            row.update(error="download_failed")
        except Exception as e:  # noqa: BLE001 - one bad item shouldn't stop the batch
            row.update(error=f"{type(e).__name__}: {e}"[:300])
        append(TRANSCRIPTS, row)
        log(f"[{n}/{len(todo)}] {row['id']}: " + (row.get("error") or f"{row['words']} words, {row.get('language')}"))


# ---------- check ----------

def post_check(text, key):
    """One Pangram call. aicheck.die()s on errors, so turn its exit into an error dict."""
    import io
    import contextlib
    err = io.StringIO()
    try:
        with contextlib.redirect_stderr(err):
            return aicheck.pangram_check(text, key)
    except SystemExit:
        msg = err.getvalue().strip()
        code = ("no_credits" if "402" in msg else "no_key" if "401" in msg
                else "rate_limited" if "429" in msg else "pangram_timeout" if "timed out" in msg
                else "pangram_error")
        return {"error": code, "message": msg[-300:]}


def cost(words):
    # Assume Pangram rounds up to the next 100 words, so the estimate never undershoots.
    return math.ceil(words / 100) * DOLLARS_PER_100_WORDS


def cmd_check(args):
    key = None if args.dash else aicheck.pangram_key()
    if not key and not args.dash:
        sys.exit("no Pangram key: put it in ~/.config/aicheck/pangram_key (or set PANGRAM_API_KEY)")
    checked = {r["id"] for r in load(CHECKS) if not r.get("error")}
    spent = sum(r.get("cost", 0) for r in load(CHECKS) if not r.get("cached"))
    rows = [r for r in load(TRANSCRIPTS) if r["id"] not in checked and not r.get("error")
            and r.get("words", 0) >= MIN_WORDS and r.get("language", "en") == "en"
            and not garbled(r.get("text", ""))]
    if args.group:
        rows = [r for r in rows if r["group"] == args.group]
    if args.min_views:
        rows = [r for r in rows if (r.get("views") or 0) >= args.min_views]
    if args.ids:
        want = [l.strip() for l in Path(args.ids).read_text().splitlines() if l.strip()]
        by = {r["id"]: r for r in rows}
        rows = [by[i] for i in want if i in by]  # in the file's order, so a cap cuts from the end
    if args.popular_first:
        rows = popular_order(rows)
    # One post per creator in the sample: a creator found under several hashtags counts once.
    by_id = {r["id"]: r for r in load(TRANSCRIPTS)}
    seen = {(by_id.get(c["id"]) or {}).get("uploader") for c in load(CHECKS) if not c.get("error")} - {None}
    uniq = []
    for r in rows:
        u = r.get("uploader")
        if u and r["group"] == "current":
            if u in seen:
                continue
            seen.add(u)
        uniq.append(r)
    rows = uniq
    if args.dash:
        return check_dash(rows)
    log(f"{len(rows)} to check, ${spent:.2f} spent so far, cap ${args.max_dollars:.2f}")
    if not args.one_by_one:
        return check_bulk(rows, key, spent, args.max_dollars)
    for n, r in enumerate(rows, 1):
        text = " ".join(r["text"].split()[:WORDS_SENT])
        c = cost(len(text.split()))
        if spent + c > args.max_dollars:
            log(f"stopping: next check would pass the ${args.max_dollars:.2f} cap")
            break
        for attempt in range(3):
            v = post_check(text, key)
            if v.get("error") not in ("pangram_timeout", "rate_limited", "pangram_lost"):
                break
            time.sleep(10 * (attempt + 1))
        out = {"id": r["id"], "group": r["group"], "category": r.get("category"),
               "words_sent": len(text.split())}
        if v.get("error"):
            out["error"] = v["error"]
            out["message"] = v.get("message")
        else:
            out.update(prediction_short=v.get("prediction_short"), headline=v.get("headline"),
                       fraction_ai=v.get("fraction_ai"), fraction_ai_assisted=v.get("fraction_ai_assisted"),
                       fraction_human=v.get("fraction_human"), link=v.get("dashboard_link"),
                       windows=[{k: w.get(k) for k in ("label", "confidence", "ai_assistance_score")}
                                for w in v.get("windows") or []],
                       cost=c)
            spent += out["cost"]
        append(CHECKS, out)
        log(f"[{n}/{len(rows)}] {r['id']}: {out.get('error') or out['headline']}  (${spent:.2f})")
        if out.get("error") in ("no_key", "no_credits"):
            log("Pangram can't answer (key or credits); stopping")
            break


def _result_row(r, text, v, c):
    out = {"id": r["id"], "group": r["group"], "category": r.get("category"), "words_sent": len(text.split())}
    if v.get("error"):
        out.update(error=v["error"], message=v.get("message"))
    else:
        out.update(prediction_short=v.get("prediction_short"), headline=v.get("headline"),
                   fraction_ai=v.get("fraction_ai"), fraction_ai_assisted=v.get("fraction_ai_assisted"),
                   fraction_human=v.get("fraction_human"), link=v.get("dashboard_link"),
                   windows=[{k: w.get(k) for k in ("label", "confidence", "ai_assistance_score")}
                            for w in v.get("windows") or []],
                   cost=c)
    return out


def check_dash(rows):
    """Use Pangram web-dashboard scans (cli/dash.py) instead of the API: rows with a scan get a check row
    (cost 0, source dashboard); the rest are queued for scanning. Run again after `dash.py add`."""
    import dash
    got = 0
    for r in rows:
        text = " ".join(r["text"].split()[:WORDS_SENT])
        v = dash.lookup(text)
        if v:
            append(CHECKS, {**_result_row(r, text, v, 0), "source": "dashboard"})
            got += 1
        else:
            n = dash.enqueue(text, f"study:{r['id']}")
    log(f"{got} judged from dashboard scans, {len(rows) - got} queued"
        + (f" ({n} in the queue): scan them with cli/dash.py, then run this again" if len(rows) > got else ""))


def check_bulk(rows, key, spent, cap):
    """Send the batch through Pangram's bulk API (20% cheaper), in jobs of at most BULK_UNITS units.
    The dollar cap is applied before anything is sent: rows that would pass it are left for later."""
    picked = []
    for r in rows:
        text = " ".join(r["text"].split()[:WORDS_SENT])
        c = round(cost(len(text.split())) * BULK_DISCOUNT, 4)
        if spent + c > cap:
            log(f"cap: {len(rows) - len(picked)} left for a later run (would pass ${cap:.2f})")
            break
        spent += c
        picked.append((r, text, c))
    for start in range(0, len(picked), BULK_UNITS):  # WORDS_SENT < 1,000, so each item is one unit
        job = picked[start:start + BULK_UNITS]
        sub = _bulk_req("POST", "/bulk", key, {"items": [{"id": r["id"], "text": t} for r, t, _ in job]})
        if sub.get("error"):
            log(f"bulk submit failed: {sub['error']} {sub.get('message', '')}")
            return
        bid = sub["bulk_id"]
        log(f"bulk job {bid}: {len(job)} items, est ${sum(c for *_, c in job):.2f}")
        for f in sub.get("failed_items") or []:
            log(f"  rejected {f.get('id')}: {f.get('error')}")
        while True:
            st = _bulk_req("GET", f"/bulk/{bid}", key)
            if st.get("status") in ("succeeded", "failed", "partial"):
                break
            log(f"  {st.get('status') or st.get('error')}: {st.get('succeeded', 0)}/{len(job)} done")
            time.sleep(10)
        results, offset = {}, 0
        while True:
            page = _bulk_req("GET", f"/bulk/{bid}/results?offset={offset}&limit=1000", key)
            for it in page.get("items") or []:
                results[it.get("id")] = it.get("result")
            for it in page.get("failed_items") or []:
                results[it.get("id")] = {"error": "pangram_failed", "message": str(it.get("error"))[:300]}
            offset += 1000
            if offset >= (page.get("total_items") or 0):
                break
        for r, text, c in job:
            v = results.get(r["id"]) or {"error": "no_result", "message": f"bulk {bid} returned nothing"}
            append(CHECKS, _result_row(r, text, v, c))
        log(f"bulk job {bid}: {st.get('status')}, {st.get('succeeded')} ok, {st.get('failed')} failed")


def _bulk_req(method, path, key, body=None):
    """aicheck._req, but returning {"error"} instead of exiting."""
    import io
    import contextlib
    err = io.StringIO()
    try:
        with contextlib.redirect_stderr(err):
            return aicheck._req(method, path, key, body)
    except SystemExit:
        msg = err.getvalue().strip()
        return {"error": "no_credits" if "402" in msg else "pangram_error", "message": msg[-300:]}


def popular_order(rows, tiers=(1_000_000, 100_000, 0)):
    """Most-viewed tier first; inside a tier, take one per hashtag in turn (shuffled), so a spending cap
    cuts evenly across hashtags instead of finishing some and skipping others."""
    rng = random.Random(20261129)
    out = []
    for i, floor in enumerate(tiers):
        ceil = tiers[i - 1] if i else float("inf")
        by_cat = defaultdict(list)
        for r in rows:
            if floor <= (r.get("views") or 0) < ceil:
                by_cat[r.get("category")].append(r)
        for v in by_cat.values():
            rng.shuffle(v)
        while any(by_cat.values()):
            for c in sorted(by_cat, key=lambda _: rng.random()):
                if by_cat[c]:
                    out.append(by_cat[c].pop())
    return out


# ---------- report ----------

def label(c):
    """Pangram's own verdict: "AI Generated" and "AI Detected" (part of the text) count as AI.
    (Bucketing by fractions doesn't work: a human verdict still carries tiny AI fractions like 1e-18.)"""
    h = c.get("headline") or ""
    if h == "AI Generated":
        return "ai"
    if h.startswith("AI"):
        return "mixed"
    return "human"


def garbled(text):
    """Whisper sometimes turns music or crosstalk into word salad with CJK/Hangul characters mixed in.
    Pangram reads that as AI, so such transcripts are left out of the checks and the counts."""
    odd = sum(1 for ch in text if ord(ch) > 0x2E80)
    return odd >= 3


EXCLUDED = DATA.parent / "excluded.json"  # hand-screened non-scripts (garbage, songs), left out of the counts


def wilson(k, n, z=1.96):
    """95% Wilson interval for k of n, in percent."""
    if not n:
        return 0.0, 0.0
    p, d = k / n, 1 + z * z / n
    c, r = p + z * z / (2 * n), z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5)
    return 100 * (c - r) / d, 100 * (c + r) / d


def cmd_report(args):
    bad = {r["id"] for r in load(TRANSCRIPTS) if garbled(r.get("text", ""))}
    if EXCLUDED.exists():
        bad |= {k for k in json.loads(EXCLUDED.read_text()) if not k.startswith("_")}
    checks = {c["id"]: c for c in load(CHECKS) if not c.get("error") and c["id"] not in bad}
    by = defaultdict(lambda: defaultdict(int))
    for c in checks.values():
        for key in (c["group"], f"{c['group']} / {c.get('category')}"):
            by[key][label(c)] += 1
            by[key]["n"] += 1
    print(f"{'group / category':44} {'n':>4} {'AI':>6} {'part AI':>8} {'human':>6}")
    for key in sorted(by):
        d = by[key]
        pct = lambda k: f"{d[k] / d['n']:.0%}"
        print(f"{key:44} {d['n']:>4} {pct('ai'):>6} {pct('mixed'):>8} {pct('human'):>6}")
    views = {r["id"]: int(r.get("views") or 0) for r in load(TRANSCRIPTS)}
    cur = [c for c in checks.values() if c["group"] == "current"]
    print(f"\ncurrent reels by views          n   AI (95% CI)       AI or part AI (95% CI)")
    for name, lo, hi in (("all", 0, 1e18), ("10k-100k", 1e4, 1e5), ("100k-1M", 1e5, 1e6), ("1M+", 1e6, 1e18),
                         ("100k+", 1e5, 1e18)):
        rs = [c for c in cur if lo <= views.get(c["id"], 0) < hi]
        a = sum(label(c) == "ai" for c in rs)
        m = a + sum(label(c) == "mixed" for c in rs)
        if rs:
            print(f"{name:28} {len(rs):>4}  {a / len(rs):4.0%} ({wilson(a, len(rs))[0]:.0f}-{wilson(a, len(rs))[1]:.0f}%)"
                  f"      {m / len(rs):4.0%} ({wilson(m, len(rs))[0]:.0f}-{wilson(m, len(rs))[1]:.0f}%)")
    spent = sum(c.get("cost", 0) for c in load(CHECKS))
    print(f"\n{len(checks)} checks, about ${spent:.2f} spent")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("fetch", "transcribe"):
        t = sub.add_parser(name)
        t.add_argument("items")
        t.add_argument("--cookies", metavar="BROWSER")
    sub.choices["fetch"].add_argument("--min-views", type=int, default=0, help="skip posts with fewer views")
    sub.choices["transcribe"].add_argument("--max-seconds", type=int, default=0,
                                           help="transcribe only the first N seconds")
    sub.choices["transcribe"].add_argument("--remote-only", action="store_true",
                                           help="never fall back to Whisper on this Mac")
    c = sub.add_parser("check")
    c.add_argument("--max-dollars", type=float, default=10.0)
    c.add_argument("--group")
    c.add_argument("--min-views", type=int, default=0)
    c.add_argument("--ids", metavar="FILE", help="check only these transcript ids (one per line), in that order")
    c.add_argument("--one-by-one", action="store_true",
                   help="one Pangram call per transcript instead of the (20%% cheaper) bulk API")
    c.add_argument("--popular-first", action="store_true",
                   help="most-viewed first, rotating through hashtags (so a cap cuts evenly)")
    c.add_argument("--dash", action="store_true",
                   help="no API: use Pangram web-dashboard scans, queueing the rest (cli/dash.py)")
    sub.add_parser("report")
    args = ap.parse_args()
    {"fetch": cmd_fetch, "transcribe": cmd_transcribe, "check": cmd_check,
     "report": cmd_report}[args.cmd](args)


if __name__ == "__main__":
    main()
