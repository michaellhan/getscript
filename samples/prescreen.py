#!/usr/bin/env python3
"""Cheap first pass before a whole-account scan: 2 reels per account, first 150 words each.

For each handle (Instagram unless written tiktok:handle) it lists the account (/admin/list: Instagram
through ScrapeCreators, under a cent; TikTok through the container, free), takes the 2 most viewed
reels of 30s+ and transcribes them (/transcribe, free: Workers AI). Then every transcript still waiting
for a verdict goes to Pangram in one bulk job (20% cheaper than one check at a time, and it doesn't use
up the site's daily admin word budget), with the Pangram key from ~/.config/aicheck/pangram_key (or
PANGRAM_API_KEY). Accounts with both reels AI are worth a full scan.py run. Results go to
prescreen.jsonl; reels already there are skipped, and transcripts a failed or capped run left pending
are sent on the next run (with no handles, a run only sends those).

    python3 prescreen.py [--max-dollars 10] handle1 tiktok:handle2 ...
"""
import argparse, json, os, sys, time, urllib.request, urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "cli"))
import aicheck  # noqa: E402  pangram_key
import study  # noqa: E402  _bulk_req, cost, BULK_DISCOUNT

API = "https://www.michael-han.com/scriptcheck/api"
OUT = os.path.join(HERE, "prescreen.jsonl")
TOKEN = open(os.path.join(HERE, "..", ".admin_token")).read().strip()
WORDS = 150
PER_ACCOUNT = 2


def call(path, body=None, timeout=180):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None,
                                 method="POST", headers={"Content-Type": "application/json",
                                                         "User-Agent": "scriptcheck-samples", "x-admin-token": TOKEN})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.load(e)
        except Exception:
            return e.code, {}
    except Exception as e:
        return 0, {"error": str(e)}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def save(rec, done):
    with open(OUT, "a") as f:
        f.write(json.dumps(rec) + "\n")
    done.setdefault(rec["handle"], {})[rec.get("code")] = rec


def transcribe(url):
    st, t = call("/transcribe", {"url": url})
    started = time.time()
    while st == 200 and t.get("status") == "working" and time.time() - started < 600:
        time.sleep(10)
        req = urllib.request.Request(f"{API}/job/{t['job']}", headers={"User-Agent": "scriptcheck-samples"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                t = json.load(r)
        except Exception:
            pass
    return st, t


def gather(handle, done):
    """List the account and transcribe its top reels; usable transcripts are saved as pending."""
    got = [r for r in done.get(handle, {}).values() if r.get("headline") or r.get("pending")]
    if len(got) >= PER_ACCOUNT or any(r.get("error") == "no_posts" for r in done.get(handle, {}).values()):
        return
    platform, _, user = handle.rpartition(":")
    st, d = call(f"/admin/list?platform={platform or 'instagram'}&u={user}", {})
    if st != 200:  # a listing failure (lister out of credit, timeout) isn't recorded, so a rerun retries
        log(f"{handle:24} listing failed: {st} {d.get('message') or d.get('error') or ''}")
        return
    posts = [p for p in (d.get("posts") or []) if (p.get("duration") or 0) >= 30]
    if not posts:
        rec = {"handle": handle, "code": None, "error": "no_posts", "message": d.get("message") or st}
        log(f"{handle:24} no reels of 30s+ ({rec['message']})")
        save(rec, done)
        return
    posts.sort(key=lambda p: -(p.get("views") or 0))
    name = posts[0].get("name")
    for tries, p in enumerate(posts):
        if len(got) >= PER_ACCOUNT or tries >= 5:  # mostly music or text-on-screen: give up
            break
        if p["id"] in done.get(handle, {}):
            continue
        rec = {"handle": handle, "name": name, "code": p["id"], "url": p["url"], "views": p.get("views")}
        st, t = transcribe(p["url"])
        words = (t.get("text") or "").split()
        if st != 200 or t.get("status") != "done" or len(words) < 40:
            rec.update(error=t.get("error") or t.get("status") or st, words=len(words))
            log(f"{handle:24} {p['id']} no usable speech ({rec['error']}, {len(words)} words)")
        else:
            rec.update(pending=True, text=" ".join(words[:WORDS]), words=len(words), start=" ".join(words[:25]))
            got.append(rec)
            log(f"{handle:24} {p['id']} {p.get('views') or 0:>9} views -> transcribed, {len(words)} words")
        save(rec, done)


def check_pending(done, cap):
    """Send every pending transcript to Pangram's bulk API in one job, up to `cap` dollars.
    Anything not sent, or sent but without a verdict back, stays pending for the next run."""
    pending = [r for recs in done.values() for r in recs.values() if r.get("pending")]
    if not pending:
        return
    key = aicheck.pangram_key()
    if not key:
        sys.exit("no Pangram key: put it in ~/.config/aicheck/pangram_key (or set PANGRAM_API_KEY)")
    picked, spent = [], 0.0
    for r in pending:
        c = round(study.cost(len(r["text"].split())) * study.BULK_DISCOUNT, 4)
        if spent + c > cap:
            log(f"cap: {len(pending) - len(picked)} left pending (would pass ${cap:.2f})")
            break
        spent += c
        picked.append(r)
    for start in range(0, len(picked), study.BULK_UNITS):  # WORDS < 1,000, so each item is one unit
        job = {str(r["code"]): r for r in picked[start:start + study.BULK_UNITS]}
        sub = study._bulk_req("POST", "/bulk", key, {"items": [{"id": i, "text": r["text"]} for i, r in job.items()]})
        if sub.get("error"):
            log(f"bulk submit failed: {sub['error']} {sub.get('message', '')}")
            return
        bid = sub["bulk_id"]
        log(f"bulk job {bid}: {len(job)} transcripts, est ${spent:.2f}")
        for f in sub.get("failed_items") or []:
            log(f"  rejected {f.get('id')}: {f.get('error')}")
        started = time.time()
        while True:
            st = study._bulk_req("GET", f"/bulk/{bid}", key)
            if st.get("status") in ("succeeded", "failed", "partial"):
                break
            if time.time() - started > 3 * 3600:
                log(f"bulk job {bid} still {st.get('status')} after 3h; rerun later to send these again")
                return
            log(f"  {st.get('status') or st.get('error')}: {st.get('succeeded', 0)}/{len(job)} done")
            time.sleep(10)
        results, offset = {}, 0
        while True:
            page = study._bulk_req("GET", f"/bulk/{bid}/results?offset={offset}&limit=1000", key)
            for it in page.get("items") or []:
                results[it.get("id")] = it.get("result") or {}
            for it in page.get("failed_items") or []:
                results[it.get("id")] = {"error": "pangram_failed", "message": str(it.get("error"))[:300]}
            offset += 1000
            if page.get("error") or offset >= (page.get("total_items") or 0):
                break
        for i, r in job.items():
            v = results.get(i)
            if not v or not v.get("headline"):  # left pending: the next run sends it again
                log(f"{r['handle']:24} {r['code']} no verdict: {(v or {}).get('error') or 'no result'}")
                continue
            rec = {k: val for k, val in r.items() if k not in ("pending", "text")}
            rec.update(headline=v["headline"], fraction_ai=v.get("fraction_ai"), link=v.get("dashboard_link"))
            save(rec, done)
            log(f"{r['handle']:24} {r['code']} {r.get('views') or 0:>9} views -> {v['headline']}")
        log(f"bulk job {bid}: {st.get('status')}, {st.get('succeeded')} ok, {st.get('failed')} failed")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-dollars", type=float, default=10.0, help="Pangram spend cap for this run")
    ap.add_argument("handles", nargs="*")
    args = ap.parse_args()
    done = {}
    if os.path.exists(OUT):
        for line in open(OUT):
            r = json.loads(line)
            done.setdefault(r["handle"], {})[r.get("code")] = r
    for handle in args.handles:
        gather(handle, done)
    check_pending(done, args.max_dollars)
    log("finished")


if __name__ == "__main__":
    main()
