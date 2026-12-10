#!/usr/bin/env python3
"""Writes site/study/data.json, the numbers behind the study page (michael-han.com/scriptcheck/study/).

Reads study/data/checks.jsonl and transcripts.jsonl (gitignored) and study/excluded.json, and uses the
same rules as `cli/study.py report`: Pangram's headline decides the label, garbled and hand-excluded
transcripts are left out. No ids, links or creator names go into the page, only hashtag, views and verdict.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "cli"))
from study import garbled, label, wilson  # noqa: E402

DATA = HERE / "data"
OUT = HERE.parent / "site" / "study" / "data.json"
MIN_TAG = 8  # hashtags with fewer checked reels are left out of the by-hashtag list
# Hashtags grouped by format, so each group has enough reels to read (main sample only).
FORMATS = [
    ("Faceless stories: Reddit, horror, recaps", ["redditstories", "scarystories", "movierecap"]),
    ("Facts: psychology, history, science", ["psychologyfacts", "historyfacts", "history", "sciencetok", "space", "didyouknow",
                          "funfacts", "conspiracy", "techtok"]),
    ("Health & fitness", ["healthtips", "fitnesstips", "nutrition"]),
    ("Advice & self-help", ["relationshipadvice", "parenting", "selfimprovement", "motivation", "careeradvice",
                            "lifehacks"]),
    ("Money", ["personalfinance", "investing", "entrepreneur", "moneytok"]),
    ("On camera: true crime, cooking, storytime", ["truecrime", "recipe", "cookinghacks", "storytime"]),
]


def load(p):
    return [json.loads(l) for l in open(p) if l.strip()]


def main():
    trans = {t["id"]: t for t in load(DATA / "transcripts.jsonl")}
    bad = {k for k in json.loads((HERE / "excluded.json").read_text()) if not k.startswith("_")}
    bad |= {i for i, t in trans.items() if garbled(t.get("text", ""))}
    checks = [c for c in load(DATA / "checks.jsonl") if not c.get("error") and c["id"] not in bad]
    short = {"ai": "a", "mixed": "m", "human": "h"}

    cur = [c for c in checks if c["group"] == "current"]
    reels = [[short[label(c)], c.get("category") or "", int(trans.get(c["id"], {}).get("views") or 0)] for c in cur]
    order = {"a": 0, "m": 1, "h": 2}
    reels.sort(key=lambda r: (order[r[0]], -r[2]))

    def share(rows):
        n = len(rows)
        a = sum(r[0] == "a" for r in rows)
        m = sum(r[0] == "m" for r in rows)
        lo, hi = wilson(a, n)
        lo2, hi2 = wilson(a + m, n)
        return {"n": n, "ai": a, "mixed": m, "ai_ci": [round(lo), round(hi)], "any_ci": [round(lo2), round(hi2)]}

    tiers = [dict(name=name, **share([r for r in reels if lo <= r[2] < hi]))
             for name, lo, hi in (("10k–100k views", 1e4, 1e5), ("100k–1M views", 1e5, 1e6), ("1M+ views", 1e6, 1e18))]
    tags = {}
    for r in reels:
        tags.setdefault(r[1], []).append(r)
    known = {t for _, ts in FORMATS for t in ts}
    assert set(tags) <= known, f"hashtags without a format: {set(tags) - known}"
    formats = []
    for name, ts in FORMATS:
        rs = [r for t in ts for r in tags.get(t, [])]
        formats.append(dict(name=name, tags=ts, dots="".join(sorted((r[0] for r in rs), key="amh".index)), **share(rs)))
    formats.sort(key=lambda f: -(f["ai"] / f["n"]))
    # Extra reels for a few hashtags (group "tagboost", study/tagboost.jsonl), counted in those tiles only,
    # one per creator and never a creator already in the main sample.
    seen = {trans.get(c["id"], {}).get("uploader") for c in cur}
    for c in checks:
        u = trans.get(c["id"], {}).get("uploader")
        if c["group"] == "tagboost" and u and u not in seen:
            seen.add(u)
            tags.setdefault(c["category"], []).append([short[label(c)], c["category"], 0])
    tag_rows = sorted((dict(tag=t, **share(rs)) for t, rs in tags.items() if len(rs) >= MIN_TAG),
                      key=lambda d: (-(d["ai"] / d["n"]), -((d["ai"] + d["mixed"]) / d["n"]), d["tag"]))

    def group(*names):
        rs = [c for c in checks if c["group"] in names]
        return {"n": len(rs), "flagged": sum(label(c) != "human" for c in rs)}

    # The trend: the same creators' back catalogs (group "trend", category = period, study/trend_ids.txt),
    # between the pre-ChatGPT control and the main sample.
    tr_ids = set((HERE / "trend_ids.txt").read_text().split())
    by_period = {}
    for c in checks:
        if c["group"] == "trend" and c["id"] in tr_ids:
            by_period.setdefault(c["category"], []).append([short[label(c)]])
    pre = [[short[label(c)]] for c in checks if c["group"] in ("human_baseline", "pre_chatgpt")]
    trend = [dict(name="Before ChatGPT", sub="before Dec 2022", **share(pre))]
    trend += [dict(name=name, sub=None, **share(by_period[k]))
              for k, name in (("2023", "2023"), ("2024", "2024"), ("2025", "2025"), ("2026H1", "Jan–Jun 2026"))]
    trend.append(dict(name="Last 120 days", sub="main sample", **share(reels)))
    for t in trend:
        t["sub"] = t["sub"] or f"{t['n']} reels"

    views = sorted(r[2] for r in reels)
    out = {
        "updated": "2026-12-09",
        "all": share(reels),
        "median_views": views[len(views) // 2],
        "tags_total": len(tags),
        "min_tag": MIN_TAG,
        "tiers": tiers,
        "trend": trend,
        "tags": tag_rows,
        "formats": formats,
        "human_control": group("human_baseline", "pre_chatgpt"),
        "ai_control": group("ai_synthetic"),
        "reels": reels,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    print(f"wrote {OUT} ({len(reels)} reels, {len(tag_rows)} hashtags)")


if __name__ == "__main__":
    main()
