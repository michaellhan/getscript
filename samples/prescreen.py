#!/usr/bin/env python3
"""Cheap first pass before a whole-account scan: 2 reels per account, first 150 words each.

For each handle (Instagram unless written tiktok:handle) it lists the account (/admin/list: Instagram
through ScrapeCreators, under a cent; TikTok through the container, free), takes the 2 most viewed
reels of 30s+, transcribes them (/transcribe, free: Workers AI) and sends the first 150 words to Pangram
(/check, ~7.5 cents each, no ref, so the account page isn't touched). Accounts with both reels AI are
worth a full scan.py run. Results go to prescreen.jsonl; reels already there are skipped.

    python3 prescreen.py handle1 tiktok:handle2 ...
"""
import json, os, sys, time, urllib.request, urllib.error

API = "https://www.michael-han.com/scriptcheck/api"
HERE = os.path.dirname(os.path.abspath(__file__))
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


def main():
    done = {}
    if os.path.exists(OUT):
        for line in open(OUT):
            r = json.loads(line)
            done.setdefault(r["handle"], {})[r.get("code")] = r
    for handle in sys.argv[1:]:
        got = [r for r in done.get(handle, {}).values() if r.get("headline")]
        if len(got) >= PER_ACCOUNT or any(r.get("error") == "no_posts" for r in done.get(handle, {}).values()):
            continue
        platform, _, user = handle.rpartition(":")
        st, d = call(f"/admin/list?platform={platform or 'instagram'}&u={user}", {})
        if st != 200:  # a listing failure (lister out of credit, timeout) isn't recorded, so a rerun retries
            log(f"{handle:24} listing failed: {st} {d.get('message') or d.get('error') or ''}")
            continue
        posts = [p for p in (d.get("posts") or []) if (p.get("duration") or 0) >= 30]
        if not posts:
            rec = {"handle": handle, "code": None, "error": "no_posts", "message": d.get("message") or st}
            log(f"{handle:24} no reels of 30s+ ({rec['message']})")
            open(OUT, "a").write(json.dumps(rec) + "\n")
            continue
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
                st, v = call("/check", {"text": " ".join(words[:WORDS])})
                if st == 200 and v.get("headline"):
                    rec.update(headline=v["headline"], fraction_ai=v.get("fraction_ai"), id=v.get("id"),
                               words=len(words), start=" ".join(words[:25]))
                    got.append(rec)
                    log(f"{handle:24} {p['id']} {p.get('views') or 0:>9} views -> {v['headline']}")
                else:
                    rec.update(error=v.get("error") or st, message=v.get("message"))
                    log(f"{handle:24} {p['id']} check failed: {rec['error']} {v.get('message') or ''}")
                    if st in (402, 429, 503):  # not recorded, so a later run tries this reel again
                        log("stopping: budget or rate limit")
                        return
            open(OUT, "a").write(json.dumps(rec) + "\n")
            done.setdefault(handle, {})[p["id"]] = rec
    log("finished")


if __name__ == "__main__":
    main()
