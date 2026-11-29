#!/usr/bin/env python3
"""Check a few reels per sample account through the live API, inside the public rate limits.

Results go to results.jsonl (one line per reel tried). Re-running skips reels already recorded
there, and the API's caches make repeats free. Build samples.json afterwards with build.py.

    python3 run.py   # with .scriptcheck/.admin_token: 3 at a time, no limits; without: ~6 min apart
"""
import json, os, threading, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

API = "https://www.michael-han.com/scriptcheck/api"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "results.jsonl")
PER_ACCOUNT = 3
TOKEN_FILE = os.path.join(HERE, "..", ".admin_token")
TOKEN = open(TOKEN_FILE).read().strip() if os.path.exists(TOKEN_FILE) else ""
# With the owner's token the visitor limits don't apply; without it, stay under 10 checks per hour.
CHECK_GAP = 0 if TOKEN else 370
WORKERS = 3 if TOKEN else 1  # the container runs at most 3 downloads at once
LOCK = threading.Lock()

# Newest reels first, pinned posts left out. Spares cover reels with no speech.
ACCOUNTS = {
    "hormozi": ["DgTUQNAovrS", "DgShHSxIu-l", "DgRP1VLoWoa", "DgQJbi0Tt5i", "DgO4Mb1oUTt", "DgNp5EYzCMs"],
    "garyvee": ["DgSjtHxskY2", "DgQ_0h9MU_A", "DgP8N7iM6mQ", "DgNSiA1sxNk", "DgLoX30yIrr", "DgKqwcJA6MU"],
    "codiesanchez": ["DgS2iKQEXGk", "DgSa5DKt8-k", "DgQBCEMjWTN", "DgKyFMYGXih", "DgIjZfdD-td", "DgGGOZ4hGNC"],
    "aliabdaal": ["DgShuCkORDw", "DgP86TluzeY", "DgNYIkLu0BQ", "DgMhQ6jOUZG", "DgKzWc9ucxk", "DgGgrfhOGMh"],
    "humphreytalks": ["DgQjV8KBVf4", "DgLWg8uym-q", "DgGMAFyThye", "Df-gSigv7Fv", "Df5Na8EBlhG", "Df3G85Iu8EF"],
    "hubermanlab": ["DgRI9GvB19G", "DgL_ZxshQyM", "DgK4r8VBc5H", "DgF_t7FSyIQ", "Df_DTm6RJm4", "DfhoMODh2Kc"],
    "mrbeast": ["DgQ999Mi7Xm", "DgFxKIIu4wh", "DfsVTzKsaab", "DfpoBzGuiQ_", "DfaF4BZOnYy", "Dero7QJsruR"],
    "entrepreneur": ["DgQhBFhATmL", "DgQS2xsybcV", "DgQS7N-T4tI", "DgQEorxvPR3", "DgNtyy1t7ZM", "DgLjQ3GSgFS", "DgLDCYtSeLN"],
    "wealth": ["DgUGad7xXD_", "DgT-cRTherR", "DgT-YkixjIQ", "DgT2WXoRx_r", "DfLHlFtptGu", "DfKG4qUBZtq"],
    "morningbrew": ["DgJCvqCxs6N", "DgI54F0Bko5", "DgIlYdphalS", "DgGMgwIh9PF", "DgF782UxwJM", "DgFz9amRkSq"],
    "dailystoic": ["DgS6fHDz1rT", "DgSoo96h42c", "DgQD1J8hkRG", "DgNNEPOzoPM", "DgF-ab6hg0O", "DgFlZhxtfzX"],
}


def post(path, body, timeout=150):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "scriptcheck-samples",
                                          **({"x-admin-token": TOKEN} if TOKEN else {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.load(e)
        except Exception:
            return e.code, {}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


STATE = {"last_check": 0.0}


def run_account(handle, codes, done):
    good = sum(1 for c in codes if done.get(c, {}).get("headline"))
    for code in codes:
        if good >= PER_ACCOUNT:
            break
        if code in done:
            continue
        url = f"https://www.instagram.com/reel/{code}/"
        rec = {"handle": handle, "code": code, "url": url}
        st, t = post("/transcribe", {"url": url})
        while st == 429:
            log(handle, code, "transcribe rate-limited, waiting 10 min")
            time.sleep(600)
            st, t = post("/transcribe", {"url": url})
        if st != 200 or t.get("status") != "done" or not t.get("text"):
            rec.update(error=t.get("error") or t.get("status") or st, message=t.get("message"))
            log(handle, code, "transcribe:", rec["error"])
        else:
            rec["words"] = len(t["text"].split())
            while True:
                with LOCK:
                    wait = CHECK_GAP - (time.time() - STATE["last_check"])
                    STATE["last_check"] = max(time.time(), STATE["last_check"] + CHECK_GAP)
                if wait > 0:
                    time.sleep(wait)
                st, v = post("/check", {"text": t["text"], "ref": t.get("ref")})
                if st != 429:
                    break
                log(handle, code, "check rate-limited, waiting 10 min")
                time.sleep(600)
            if st == 200 and v.get("headline"):
                rec.update(headline=v["headline"], short=v.get("prediction_short"),
                           fraction_ai=v.get("fraction_ai"), id=v.get("id"))
                good += 1
                log(handle, code, rec["words"], "words ->", v["headline"], v.get("id"))
            else:
                rec.update(error=v.get("error") or st, message=v.get("message"))
                log(handle, code, "check:", rec["error"], v.get("message"))
        with LOCK:
            with open(OUT, "a") as f:
                f.write(json.dumps(rec) + "\n")


def main():
    done = {}
    if os.path.exists(OUT):
        for line in open(OUT):
            r = json.loads(line)
            done[r["code"]] = r
    with ThreadPoolExecutor(WORKERS) as pool:
        for f in [pool.submit(run_account, h, c, done) for h, c in ACCOUNTS.items()]:
            f.result()
    log("finished")


if __name__ == "__main__":
    main()
