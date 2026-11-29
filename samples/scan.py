#!/usr/bin/env python3
"""Scan whole accounts through the live API (POST /scan), to find sample accounts.

Each scan checks 10 videos (the most viewed of the last 50 that are 30s+). Results go to scans.jsonl,
one line per finished scan; handles already there are skipped. Needs .admin_token (repo root).

    python3 scan.py tiktok:someone instagram:other ...   # platform defaults to tiktok
"""
import json, os, sys, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

API = "https://www.michael-han.com/scriptcheck/api"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "scans.jsonl")
TOKEN = open(os.path.join(HERE, "..", ".admin_token")).read().strip()
PARALLEL = 2  # each scan runs 2 downloads at once; the container takes 3


def call(path, body=None):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode() if body is not None else None,
                                 method="POST" if body is not None else "GET",
                                 headers={"Content-Type": "application/json", "User-Agent": "scriptcheck-samples",
                                          "x-admin-token": TOKEN})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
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


def scan(target):
    platform, _, handle = target.rpartition(":")
    platform = platform or "tiktok"
    url = f"https://www.tiktok.com/@{handle}" if platform == "tiktok" else f"https://www.instagram.com/{handle}/"
    st, s = call("/scan", {"input": url})
    if st != 200:
        log(handle, "start failed", st, s.get("error"), s.get("message"))
        return {"platform": platform, "handle": handle, "error": s.get("error") or st, "message": s.get("message")}
    sid = s["id"]
    started = time.time()
    while s.get("status") in ("listing", "running") and time.time() - started < 40 * 60:
        time.sleep(20)
        st, s2 = call(f"/scan/{sid}")
        if st == 200:
            s = s2
    r = s.get("report") or {}
    rec = {"platform": platform, "handle": handle, "id": sid, "status": s.get("status"), "account": s.get("account"),
           "name": s.get("name"), "n": r.get("n"), "ai": r.get("ai"), "mixed": r.get("mixed"), "human": r.get("human"),
           "avg_ai": r.get("avg_ai"), "halt": s.get("halt"), "error": s.get("error"), "message": s.get("message")}
    log(f"{handle:24} {rec['status']:8} n={rec['n']} ai={rec['ai']} mixed={rec['mixed']} human={rec['human']} "
        f"avg={(rec['avg_ai'] or 0):.0%}  {rec['account']}  {rec.get('halt') or rec.get('message') or ''}")
    with open(OUT, "a") as f:
        f.write(json.dumps(rec) + "\n")
    return rec


def main():
    seen = set()
    if os.path.exists(OUT):
        for line in open(OUT):
            r = json.loads(line)
            if r.get("status") == "done" and r.get("n") and not r.get("halt"):
                seen.add(f"{r['platform']}:{r['handle']}")
    todo = [t if ":" in t else "tiktok:" + t for t in sys.argv[1:]]
    todo = [t for t in todo if t not in seen]
    with ThreadPoolExecutor(PARALLEL) as pool:
        list(pool.map(scan, todo))
    log("finished")


if __name__ == "__main__":
    main()
