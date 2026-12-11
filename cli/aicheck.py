#!/usr/bin/env python3
"""aicheck: pull the spoken script out of an Instagram reel or TikTok and check it with Pangram.

  aicheck URL [URL ...]          transcribe each video, then send the script to Pangram
  aicheck --text-only URL        just print the transcript
  aicheck --cookies chrome URL   use your browser's login (Instagram often needs this)

Pangram: set PANGRAM_API_KEY (or put the key in ~/.config/aicheck/pangram_key) to get the
verdict right in the terminal. Without a key, the script is copied to the clipboard and
pangram.com opens so you can paste it into the web checker (20 free checks a day).
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
# 4-bit turbo: ~0.5 GB in memory, near large-v3 accuracy, a few seconds per reel.
WHISPER_MODEL = os.environ.get("AICHECK_WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo-q4")
PANGRAM_BASE = "https://text.external-api.pangram.com"
PANGRAM_MODEL = os.environ.get("AICHECK_PANGRAM_MODEL", "pangram-4")
OUT_DIR = HERE / "transcripts"


def die(msg):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(1)


class NoCredits(SystemExit):
    """Pangram answered 402. A SystemExit, so callers that only expect die() still stop."""


def log(msg):
    print(f"· {msg}", file=sys.stderr, flush=True)


# ---------- 1. download ----------

def download_audio(url, workdir, cookies=None):
    """Fetch the video's audio with yt-dlp. Returns (audio_path, metadata)."""
    cmd = ["yt-dlp", "--no-playlist", "--no-warnings", "-q",
           "-f", "bestaudio/best[acodec!=none]", "-x", "--audio-format", "m4a",
           "-o", str(Path(workdir) / "audio.%(ext)s"),
           "--print-json", "--no-simulate"]
    cookies = cookies or os.environ.get("AICHECK_COOKIES")
    if cookies:
        cmd += ["--cookies-from-browser", cookies]
    cmd.append(url)
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        err = (p.stderr or "").strip().splitlines()
        hint = ""
        if any("Requested format is not available" in l for l in err):
            die("this post has no audio track to transcribe (photo post, or the audio was removed)")
        if "instagram" in url and not cookies:
            hint = ("\n  Instagram hides many reels from logged-out visitors. Use your browser's login:"
                    "\n    aicheck --cookies chrome URL      (or safari / firefox / arc / brave)"
                    "\n  or make it the default:  export AICHECK_COOKIES=chrome")
        die("download failed: " + (err[-1] if err else "unknown yt-dlp error") + hint)
    meta = {}
    for line in p.stdout.splitlines():
        if line.startswith("{"):
            try:
                meta = json.loads(line)
            except json.JSONDecodeError:
                pass
    files = sorted(Path(workdir).glob("audio.*"))
    if not files:
        die("yt-dlp finished but no audio file was written")
    return files[0], meta


# ---------- 2. transcribe ----------

def transcribe_inprocess(audio):
    import mlx_whisper
    r = mlx_whisper.transcribe(str(audio), path_or_hf_repo=WHISPER_MODEL,
                               condition_on_previous_text=False)
    # Whisper invents filler ("Thank you.") over music-only stretches, often with full
    # confidence. Drop known filler lines and segments far too sparse to be real speech.
    filler = {"thank you", "thank you very much", "thanks for watching", "you", "bye",
              "please subscribe", "thank you for watching", "music"}
    keep = []
    for seg in r.get("segments", []):
        t = seg["text"].strip()
        norm = "".join(c for c in t.lower() if c.isalnum() or c == " ").strip()
        dur = max(seg.get("end", 0) - seg.get("start", 0), 0.1)
        words = len(t.split())
        if norm in filler or (dur > 8 and words / dur < 0.3):
            continue
        if seg.get("no_speech_prob", 0) > 0.6 and seg.get("avg_logprob", 0) < -1.0:
            continue
        keep.append(t)
    return {"text": " ".join(t for t in keep if t), "language": r.get("language")}


def transcribe(audio):
    """Run whisper on the Mac mini (cli/remote_whisper.py), else in a child process here (keeps the model's
    memory out of this one).

    The default 4-bit model stays well under 1.5 GB, so it runs straight away. Set
    AICHECK_HEAVY=1 (e.g. with a bigger AICHECK_WHISPER_MODEL) to queue it through `heavy`.
    """
    sys.path.insert(0, str(HERE))
    import remote_whisper  # Whisper on the Mac mini when it answers (AICHECK_REMOTE=off: always here)
    w = remote_whisper.Worker(WHISPER_MODEL, heavy=bool(os.environ.get("AICHECK_HEAVY"))).start()
    if w:
        with w:
            try:
                return w.transcribe(audio)
            except (OSError, RuntimeError) as e:
                log(f"Mac mini transcription failed ({e}); transcribing here")
    cmd = [sys.executable, str(Path(__file__).resolve()), "--_transcribe", str(audio)]
    heavy = shutil.which("heavy") or os.path.expanduser("~/.local/bin/heavy")
    if os.environ.get("AICHECK_HEAVY") and os.path.exists(heavy):
        log("queued through heavy (may wait for a free slot)")
        cmd = [heavy, "-a"] + cmd
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        die("transcription failed:\n" + p.stderr.strip()[-2000:])
    line = [l for l in p.stdout.splitlines() if l.startswith("{")][-1]
    return json.loads(line)


# ---------- 3. pangram ----------

def pangram_key():
    k = os.environ.get("PANGRAM_API_KEY")
    if k:
        return k.strip()
    f = Path.home() / ".config" / "aicheck" / "pangram_key"
    if f.exists():
        return f.read_text().strip()
    return None


def _req(method, path, key, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(PANGRAM_BASE + path, data=data, method=method,
                                 headers={"x-api-key": key, "Content-Type": "application/json",
                                          "User-Agent": "aicheck/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        reasons = {401: "API key missing or invalid", 402: "out of Pangram credits",
                   403: "model not enabled for this key", 429: "rate limited"}
        msg = f"Pangram HTTP {e.code} ({reasons.get(e.code, 'request failed')}): {detail}"
        if e.code == 402:
            print(f"error: {msg}", file=sys.stderr)
            raise NoCredits(1)
        die(msg)


def pangram_check(text, key):
    task = _req("POST", "/task", key, {"text": text, "model": PANGRAM_MODEL,
                                       "public_dashboard_link": True})
    tid = task["task_id"]
    for _ in range(120):
        r = _req("GET", f"/task/{tid}", key)
        stage = r.get("stage")
        if stage == "STAGE_SUCCESS" or "fraction_ai" in r:
            return r
        if stage == "STAGE_FAILED":
            die("Pangram could not analyse it: " + str(r.get("headline")))
        time.sleep(1.5)
    die("Pangram timed out")


def bar(frac, width=24):
    n = round(frac * width)
    return "█" * n + "░" * (width - n)


def print_verdict(r):
    ai, assisted, human = (r.get("fraction_ai", 0), r.get("fraction_ai_assisted", 0),
                           r.get("fraction_human", 0))
    print()
    print(f"  PANGRAM: {r.get('headline', r.get('prediction_short', '?'))}")
    print(f"  {r.get('prediction', '')}")
    print(f"    AI-generated  {bar(ai)} {ai:6.1%}")
    print(f"    AI-assisted   {bar(assisted)} {assisted:6.1%}")
    print(f"    Human         {bar(human)} {human:6.1%}")
    wins = r.get("windows") or []
    flagged = [w for w in wins if w.get("label") != "Human Written"]
    if flagged and len(wins) > 1:
        print("  Flagged passages:")
        for w in flagged:
            snippet = " ".join(w.get("text", "").split())
            snippet = snippet[:140] + ("…" if len(snippet) > 140 else "")
            print(f"    [{w.get('label')}, {w.get('confidence')} confidence] {snippet}")
    if r.get("dashboard_link"):
        print(f"  Full report: {r['dashboard_link']}")
    print()


def open_web_checker(text):
    try:
        subprocess.run(["pbcopy"], input=text, text=True, check=True)
        copied = True
    except Exception:
        copied = False
    print("\n  No Pangram API key set, so opening the web checker instead.")
    print("  The script is " + ("on your clipboard: paste it into the box." if copied
                               else "printed above: copy it into the box."))
    print("  (For results right here, set PANGRAM_API_KEY. See --help.)\n")
    webbrowser.open("https://www.pangram.com/dashboard")


# ---------- main ----------

def process(url, args, key):
    with tempfile.TemporaryDirectory(prefix="aicheck-") as tmp:
        log(f"downloading {url}")
        audio, meta = download_audio(url, tmp, args.cookies)
        who = meta.get("uploader") or meta.get("channel") or "?"
        dur = meta.get("duration")
        log(f"got audio: @{who}" + (f", {dur:.0f}s" if isinstance(dur, (int, float)) else ""))
        log("transcribing (whisper)…")
        t = transcribe(audio)
    text = t["text"]
    print(f"\n── Script ({len(text.split())} words, lang={t.get('language')}) ── @{who}")
    print(text or "(no speech found)")

    OUT_DIR.mkdir(exist_ok=True)
    vid = meta.get("id") or str(int(time.time()))
    out = OUT_DIR / f"{meta.get('extractor_key', 'video').lower()}_{vid}.txt"
    out.write_text(f"{url}\n@{who}\n\n{text}\n")
    log(f"saved {out.relative_to(HERE)}")

    if args.text_only or not text:
        return
    if len(text.split()) < 50:
        log("heads up: under ~50 words, AI detection is unreliable")
    if args.dash or key:
        r = None
        if not args.dash:
            log("sending to Pangram…")
            try:
                r = pangram_check(text, key)
            except NoCredits:
                log("the API is out of credits; using the web dashboard queue (cli/dash.py)")
        if r is None:
            import dash
            r = dash.lookup(text)
            if r is None:
                n = dash.enqueue(text, f"aicheck:{out.name}")
                log(f"queued for a dashboard scan ({n} queued): see cli/dash.py, then run this again")
                return
            log("verdict from a Pangram dashboard scan")
        print_verdict(r)
        out.with_suffix(".pangram.json").write_text(json.dumps(r, indent=2))
    else:
        open_web_checker(text)


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "--_transcribe":
        print(json.dumps(transcribe_inprocess(sys.argv[2])))
        return
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("urls", nargs="+", help="Instagram reel or TikTok URL(s)")
    ap.add_argument("--text-only", action="store_true", help="print the transcript, skip Pangram")
    ap.add_argument("--dash", action="store_true",
                    help="skip the API: use a Pangram web-dashboard scan, or queue one (cli/dash.py)")
    ap.add_argument("--cookies", metavar="BROWSER",
                    help="use logins from this browser (chrome, safari, firefox…), needed for some Instagram reels")
    args = ap.parse_args()
    if not shutil.which("yt-dlp"):
        die("yt-dlp not found (brew install yt-dlp)")
    key = None if args.text_only or args.dash else pangram_key()
    if len(args.urls) > 1 and not key and not args.text_only:
        log("no API key: only the last script will be left on the clipboard")
    for u in args.urls:
        process(u, args, key)


if __name__ == "__main__":
    main()
