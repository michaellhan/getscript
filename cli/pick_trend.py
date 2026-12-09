"""Pick posts for the 2023 -> 2026 trend from the back catalogs of the creators in the big current sample
(study/data/catalogs2/<handle>.txt: id|yyyymmdd|duration|views[|...]).

Periods: 2023, 2024, 2025, 2026H1 (Jan-Jun). The ends of the curve are already measured: pre-ChatGPT
(group pre_chatgpt, 0 of 109) and the big sample (group current, late 2026).
Eligible posts: 15s+, 10k+ views, in the period. Inside a period the picks go round-robin over creators
(shuffled), so as many creators as possible are in it and none dominates.

  python3 cli/pick_trend.py [PER_PERIOD=200] > study/trend.jsonl
Prints study items (group "trend", category = period, note = creator) as JSON lines.
"""
import collections
import glob
import json
import os
import random
import sys

D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "study", "data")
PERIODS = {"2023": ("20230101", "20231231"), "2024": ("20240101", "20241231"),
           "2025": ("20250101", "20251231"), "2026H1": ("20260101", "20260630")}


def main():
    per = int(sys.argv[1]) if len(sys.argv) > 1 else 200
    T = {}
    for line in open(f"{D}/transcripts.jsonl"):
        d = json.loads(line)
        T[d["id"]] = d
    sampled = set()
    for line in open(f"{D}/checks.jsonl"):
        c = json.loads(line)
        if c["group"] == "current" and not c.get("error") and c["id"] in T and T[c["id"]].get("uploader"):
            sampled.add(T[c["id"]]["uploader"])
    pool = {k: collections.defaultdict(list) for k in PERIODS}
    for f in sorted(glob.glob(f"{D}/catalogs2/*.txt")):
        h = os.path.basename(f)[:-4]
        if h not in sampled:
            continue
        for line in open(f):
            p = line.strip().split("|")
            if len(p) < 4:
                continue
            try:
                dur, views = float(p[2]), int(p[3])
            except ValueError:
                continue
            if dur < 15 or views < 10_000:
                continue
            for k, (lo, hi) in PERIODS.items():
                if lo <= p[1] <= hi:
                    pool[k][h].append(p[0])
    items = []
    for k, by_creator in pool.items():
        rng = random.Random(f"trend-{k}")
        queues = {h: rng.sample(v, len(v)) for h, v in sorted(by_creator.items())}
        order = sorted(queues, key=lambda _: rng.random())
        picked = []
        while len(picked) < per and any(queues.values()):
            for h in order:
                if queues[h] and len(picked) < per:
                    picked.append((h, queues[h].pop()))
        print(f"{k}: {len(by_creator)} creators, {sum(map(len, by_creator.values()))} eligible posts, "
              f"picked {len(picked)} from {len({h for h, _ in picked})} creators", file=sys.stderr)
        items += [dict(id=f"tr_{vid}", group="trend", category=k, note=h,
                       url=f"https://www.tiktok.com/@_/video/{vid}") for h, vid in picked]
    random.Random(2023).shuffle(items)
    for i in items:
        print(json.dumps(i))


if __name__ == "__main__":
    main()
