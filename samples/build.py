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
    # flagged: big accounts that don't look like AI pages (a "Dr." parenting coach, a face-on finance show)
    # (humandisc, mryanpsychology, stickman.timemachine, heartstories14 dropped 2026-12-02: faceless pages
    # that read as AI without a check)
    "tiktok:drdeborahparenting", "instagram:humphreytalks",
    # real people on camera: a midwife's food series (all AI), a student activist (personal reels human,
    # explainers AI)
    "instagram:raquels.pantry", "instagram:nigel.tatem",
    # found via Instagram's "similar accounts" to Nigel + prescreen.py: a verified Berkeley student's
    # career/fin-aid advice (all AI), a face-on politics explainer (9 of 10)
    "instagram:fatimahs.guide", "instagram:korbi.explains",
    # a debate coach on camera (277k followers, 6 of 10 AI)
    "instagram:drkevinliu",
    # finance careers coaches on camera: an ex-Morgan Stanley CFA (96k, 10 of 10 AI), an ex-banker money
    # explainer (26k, 7 of 10)
    "instagram:chase_enloe", "instagram:conor.talks",
    # big TikTok experts on camera, found among the study's AI-flagged creators: a licensed therapist (904k),
    # a functional-medicine doctor (575k), a career/habits coach (565k), an executive recruiter (487k), a
    # therapist-coach for midlife women (126k), an ex-NFL trainer (95k); 9 or 10 of 10 AI each
    "tiktok:therapytothepoint", "tiktok:drgreghealth", "tiktok:hattie_willoughby7", "tiktok:elite.recruiter",
    "tiktok:midlifewithmeaning", "tiktok:coach.julian.health",
    # a faith/philosophy account (9 of 10 AI), scanned from the page
    "instagram/6012491048",  # gxbe.bl
    # human: smaller accounts in formats that are mostly AI elsewhere (horror series, money listicles)
    "tiktok:ajestories", "tiktok:the.finance.engineer", "instagram:cloudsjoo", "tiktok:market.narratives",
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
