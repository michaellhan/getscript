#!/usr/bin/env python3
"""Write site/samples.json (the landing page's "Sample accounts") from results.jsonl.

For each sample handle it opens one saved check to learn the account key, then snapshots that
account's live stats. Run after run.py, then commit and push the page.
"""
import json, os, time, urllib.request

API = "https://www.michael-han.com/scriptcheck/api"
HERE = os.path.dirname(os.path.abspath(__file__))
DEST = os.path.join(HERE, "..", "site", "samples.json")
# Accounts checked before this batch that belong in the strip too (platform/account id).
EXTRA = []
# Of run.py's accounts, the ones that stay in the strip (none now: big names read as obviously human).
KEEP = []
# Accounts found by whole-account scans (scan.py) that go in the strip: "platform:handle" as in scans.jsonl,
# or an account key ("platform/id") for an account scanned some other way (the page).
SCANNED = [
    # Trimmed 2026-12-03 from 20 to 6 (too many). Dropped: drdeborahparenting, raquels.pantry,
    # nigel.tatem, korbi.explains, drkevinliu, conor.talks, hattie_willoughby7, elite.recruiter,
    # midlifewithmeaning, coach.julian.health, gxbe.bl (instagram/6012491048), ajestories, cloudsjoo,
    # market.narratives.
    # Instagram creator, 10 of 10 AI (added 2026-12-03)
    "instagram:_d.em.a_",
    # Dropped 2026-12-08 as too obviously AI (all "N signs of..." listicles): therapytothepoint, drgreghealth.
    # Added 2026-12-08 from the page's scans: ZAUEY (Claire Zau, 79% AI avg), Atlas Berry (62% AI avg)
    "instagram/74733617945", "instagram/262729234",
    # an ex-Morgan Stanley CFA finance-careers coach (10 of 10), a Berkeley student's career advice (10 of 10)
    "instagram:chase_enloe", "instagram:fatimahs.guide",
    # mixed: a big face-on finance show, about half AI (7 AI, 6 human)
    "instagram:humphreytalks",
    # human for contrast: a money-listicle account in a format that's mostly AI elsewhere (0 of 10)
    "tiktok:the.finance.engineer",
]


def get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": "scriptcheck-samples"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def main():
    from run import ACCOUNTS
    first = {}
    for line in open(os.path.join(HERE, "results.jsonl")):
        r = json.loads(line)
        if r.get("id") and r["handle"] in ACCOUNTS and r["handle"] in KEEP and r["handle"] not in first:
            first[r["handle"]] = r["id"]
    keys = []
    for handle, rid in first.items():
        meta = get(f"/result/{rid}").get("meta") or {}
        if meta.get("platform") and meta.get("handle"):
            keys.append((handle, f"{meta['platform']}/{meta['handle']}"))
        else:
            print("no account for", handle)
    keys += [(k, k) for k in EXTRA]
    scans = {}
    if os.path.exists(os.path.join(HERE, "scans.jsonl")):
        for line in open(os.path.join(HERE, "scans.jsonl")):
            r = json.loads(line)
            if r.get("account"):
                scans[f"{r['platform']}:{r['handle']}"] = r["account"]
    for t in SCANNED:
        if "/" in t:
            keys.append((t, t))
        elif t in scans:
            keys.append((t.split(":")[1], scans[t]))
        else:
            print("no scan for", t)
    accounts = []
    for handle, key in keys:
        a = get(f"/account/{key}")
        t = a["totals"]
        accounts.append({
            "key": key, "platform": a.get("platform"), "name": a.get("name"), "username": a.get("username"),
            "reels": t["reels"], "ai": t["ai"], "mixed": t["mixed"], "human": t["human"],
            "avg_ai": round(t["avg_ai"], 4),
        })
        print(f"{handle:15} {key:32} {t['reels']} reels  ai {t['ai']}  mixed {t['mixed']}  human {t['human']}  avg {t['avg_ai']:.0%}")
    with open(DEST, "w") as f:
        json.dump({"updated": time.strftime("%Y-%m-%d"), "accounts": accounts}, f, indent=1)
        f.write("\n")
    print("wrote", os.path.normpath(DEST))


if __name__ == "__main__":
    main()
