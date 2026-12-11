"""getscript fetcher: turns a reel/TikTok/YouTube link (or an uploaded video) into small mono MP3
audio, or, for a YouTube video with captions, into the captions themselves.

Runs inside a Cloudflare Container behind the getscript Worker, and on the Mac mini (behind a
Cloudflare Tunnel) for YouTube links the container is blocked on. Stdlib only, plus yt-dlp, deno
(yt-dlp's YouTube player solver) and ffmpeg. FETCH_KEY set: every POST must carry it in X-Fetch-Key.

  GET  /health            -> "ok"
  POST /audio   {"url"}   -> audio/mpeg, metadata in the X-Meta header (base64 JSON); for YouTube with
                             captions: JSON {"captions": {"segments": [[start, text]...], "kind", "lang"}, "meta"}
  POST /convert <bytes>   -> audio/mpeg (for uploaded video/audio files)
  POST /list {"platform", "username", "limit"} -> {"posts": [...]}, an account's newest posts with views (TikTok)
Errors come back as JSON {"error": code, "message": text}.
"""
import base64
import glob
import hmac
import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_SECONDS = 600          # reels are short; refuse anything longer than 10 minutes
YT_MAX_SECONDS = 1800      # YouTube without captions: Whisper up to 30 minutes
MAX_UPLOAD = 100 * 1024 * 1024
FETCH_KEY = os.environ.get("FETCH_KEY", "")


def is_youtube(url):
    return bool(re.match(r"https://([\w-]+\.)*(youtube\.com|youtu\.be)/", url, re.I))


def to_mp3(src, dst, max_seconds=MAX_SECONDS):
    # 16 kHz mono 32 kbps: all Whisper needs, ~240 KB a minute.
    p = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", src, "-vn",
                        "-ac", "1", "-ar", "16000", "-b:a", "32k", "-t", str(max_seconds), dst],
                       capture_output=True, text=True, timeout=300)
    if p.returncode != 0 or not os.path.exists(dst) or os.path.getsize(dst) < 1000:
        err = p.stderr.strip().splitlines()[-1:] or ["no audio stream"]
        raise Fail(422, "no_audio", "Couldn't find any audio in that file (" + err[0][:200] + ")")


class Fail(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def classify(stderr):
    s = stderr.lower()
    if "requested format is not available" in s or "no video in this post" in s:
        return Fail(422, "no_audio", "That post has no audio to transcribe (a photo post, or the sound was removed).")
    if "confirm you" in s and "bot" in s or "sign in to confirm" in s:
        return Fail(403, "blocked", "YouTube blocked this download. Try again in a minute, or upload the video file instead.")
    if "video unavailable" in s or "private video" in s:
        return Fail(404, "unavailable", "That video is private, removed or unavailable.")
    if "login" in s or "cookies" in s or "empty media response" in s or "rate-limit" in s or "private" in s:
        return Fail(403, "blocked", "Instagram wouldn't hand this one over without a login. Try again in a minute, or upload the video file instead.")
    if "duration" in s and "match" in s or "does not pass filter" in s:
        return Fail(422, "too_long", "That video is too long to transcribe here.")
    if "unsupported url" in s:
        return Fail(400, "bad_url", "That doesn't look like a reel, TikTok or YouTube link.")
    if "ip address is blocked" in s or "not available in your" in s:
        return Fail(403, "blocked", "The platform blocked this request. Try again later, or upload the video file instead.")
    last = [l for l in stderr.strip().splitlines() if l.strip()][-1:] or ["unknown error"]
    return Fail(502, "fetch_failed", "Couldn't download that video: " + last[0][:240])


def video_info(meta, url):
    platform = (meta.get("extractor_key") or "").lower()
    if platform.startswith("youtube"):
        platform = "youtube"
    return {
        "id": meta.get("id"),
        "platform": platform,
        "title": (meta.get("title") or "")[:300] or None,
        # The creator's display name ("NASA"), as opposed to the @username ("nasa").
        # Instagram puts it in uploader; TikTok puts its nickname in channel; YouTube in channel.
        "name": (meta.get("channel") if platform in ("tiktok", "youtube") else meta.get("uploader")) or None,
        "uploader": meta.get("uploader") or meta.get("channel"),
        "handle": (meta.get("uploader_id") or meta.get("channel") or "").lstrip("@") or None,
        # Instagram: channel is the @username. TikTok: uploader is the @username.
        "username": (meta.get("channel") if platform == "instagram"
                     else (meta.get("uploader_id") or "").lstrip("@") or None if platform == "youtube"
                     else meta.get("uploader")),
        "duration": meta.get("duration"),
        "caption": (meta.get("description") or "")[:2000],
        "url": meta.get("webpage_url") or url,
        # Which download the audio came from, and what was on offer (for debugging bad picks).
        "format": meta.get("format_id"),
        "formats": [f"{f.get('format_id')}:{f.get('acodec')}:{f.get('vcodec')}" for f in meta.get("formats") or []][:30],
    }


def pick_track(meta):
    """The best caption track: uploaded captions in the video's language, then English, then any;
    else YouTube's automatic captions in the spoken language (not a machine translation)."""
    lang = (meta.get("language") or "").split("-")[0].lower()
    def json3(tracks):
        return next((t.get("url") for t in tracks or [] if t.get("ext") == "json3" and t.get("url")), None)
    subs = {k: v for k, v in (meta.get("subtitles") or {}).items() if k != "live_chat"}
    auto = meta.get("automatic_captions") or {}
    base = lambda k: k.replace("-orig", "").split("-")[0].lower()
    # YouTube marks every auto-dubbed language "-orig" too (one video had 20), so a track is only
    # trusted when it matches the video's language, or is the only one of its kind.
    orig = [k for k in auto if k.endswith("-orig")]
    if lang:
        order = [("manual", k) for k in subs if base(k) == lang]
        order += [("auto", k) for k in orig if base(k) == lang]
        order += [("auto", k) for k in auto if k.lower() == lang]
    else:
        order = [("manual", k) for k in subs if base(k) == "en"]
        order += [("manual", k) for k in subs] if len(subs) == 1 else []
        order += [("auto", k) for k in orig] if len(orig) == 1 else [("auto", k) for k in orig if base(k) == "en"]
    if not order and len(orig) == 1:
        order = [("auto", orig[0])]
    # Nothing that surely matches the spoken language: Whisper on the audio works it out instead.
    for kind, k in order:
        u = json3((subs if kind == "manual" else auto).get(k))
        if u:
            return kind, k.replace("-orig", ""), u
    return None


TAG = re.compile(r"\[(?:music|applause|laughter|silence|inaudible|__)[^\]]*\]|>>|&gt;&gt;", re.I)


def fetch_captions(url, meta):
    track = pick_track(meta)
    if not track:
        return None
    kind, lang, cap_url = track
    try:
        req = urllib.request.Request(cap_url, headers={"User-Agent": "Mozilla/5.0"})
        data = json.loads(urllib.request.urlopen(req, timeout=30).read() or b"{}")
    except Exception as e:  # captions are a shortcut: fall back to the audio
        print("[fetcher] captions failed", type(e).__name__, str(e)[:200], flush=True)
        return None
    segs = []
    for ev in data.get("events") or []:
        text = "".join(sg.get("utf8", "") for sg in ev.get("segs") or [])
        text = TAG.sub(" ", text.replace("\n", " "))
        text = re.sub(r"\s+", " ", text).strip()
        if text:
            segs.append([round((ev.get("tStartMs") or 0) / 1000, 1), text])
    if sum(len(t.split()) for _, t in segs) < 5:
        return None
    return {"segments": segs, "kind": kind, "lang": lang}


def fetch_youtube(url):
    """YouTube: its own captions when it has them (free, any length), else the audio up to 30 min."""
    p = subprocess.run(["yt-dlp", "--no-playlist", "--no-warnings", "--socket-timeout", "20",
                        "-J", "--skip-download", url], capture_output=True, text=True, timeout=120)
    try:
        meta = json.loads(p.stdout or "null") or {}
    except json.JSONDecodeError:
        meta = {}
    if p.returncode != 0 or not meta:
        raise classify(p.stderr or "")
    if meta.get("is_live") or meta.get("live_status") == "is_upcoming":
        raise Fail(422, "live", "That's a live stream. Try it again once it has ended.")
    caps = fetch_captions(url, meta)
    info = video_info(meta, url)
    if caps:
        return None, info, caps
    if (meta.get("duration") or 0) > YT_MAX_SECONDS:
        raise Fail(422, "too_long", "That video has no captions and is over 30 minutes, too long to transcribe here.")
    audio, _ = fetch_audio(meta.get("webpage_url") or url, YT_MAX_SECONDS)
    return audio, info, None


def fetch_audio(url, max_seconds=MAX_SECONDS):
    work = tempfile.mkdtemp(prefix="sc-")
    try:
        cmd = ["yt-dlp", "--no-playlist", "--no-warnings", "--no-progress", "--socket-timeout", "20",
               # TikTok lists its background-music track as format "audio": with a song under the
               # talking, that is the song alone ("No speech"). Take the video's own audio instead;
               # the music track stays the last resort (photo posts have nothing else).
               "-f", "bestaudio[format_id!=audio]/best[acodec!=none][height<=720]/best[acodec!=none]/bestaudio/best",
               "--match-filter", f"duration <=? {max_seconds}",
               "-o", os.path.join(work, "in.%(ext)s"),
               "--print-json", "--no-simulate", url]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=150 if max_seconds <= MAX_SECONDS else 420)
        meta = {}
        for line in p.stdout.splitlines():
            if line.startswith("{"):
                try:
                    meta = json.loads(line)
                except json.JSONDecodeError:
                    pass
        files = glob.glob(os.path.join(work, "in.*"))
        if p.returncode != 0 or not files:
            if meta and not files and meta.get("duration", 0) > max_seconds:
                raise Fail(422, "too_long", "That video is over 10 minutes. This is built for reels.")
            raise classify(p.stderr or "")
        out = os.path.join(work, "out.mp3")
        try:
            to_mp3(files[0], out, max_seconds)
        except Fail as e:
            if e.code == "no_audio":
                raise Fail(422, "no_audio", "That post has no sound to transcribe (Instagram may have removed its audio).")
            raise
        with open(out, "rb") as f:
            audio = f.read()
        info = video_info(meta, url)
        return audio, info
    finally:
        shutil.rmtree(work, ignore_errors=True)


def list_profile(platform, username, limit):
    """An account's most recent posts, newest first: [{id, url, duration, timestamp, title}]."""
    if platform != "tiktok":
        raise Fail(422, "unsupported", "Only TikTok accounts can be listed.")
    cmd = ["yt-dlp", "--flat-playlist", "--no-warnings", "--socket-timeout", "20",
           "--playlist-items", f"1:{limit}", "-J", f"https://www.tiktok.com/@{username}"]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    try:
        data = json.loads(p.stdout or "null") or {}
    except json.JSONDecodeError:
        data = {}
    if p.returncode != 0 or not data:
        s = (p.stderr or "").lower()
        if "doesn't exist" in s or "not exist" in s or "404" in s or "unable to find" in s or "secondary user id" in s:
            raise Fail(404, "no_account", f"Couldn't find a TikTok account called @{username} (check the spelling).")
        if "private" in s:
            raise Fail(403, "private", f"@{username}'s account is private.")
        raise classify(p.stderr or "")
    posts = []
    for e in data.get("entries") or []:
        if not e or not e.get("id"):
            continue
        posts.append({
            "id": str(e["id"]),
            "url": e.get("url") or f"https://www.tiktok.com/@{username}/video/{e['id']}",
            "duration": e.get("duration"),
            "timestamp": e.get("timestamp"),
            "views": e.get("view_count"),
            "title": (e.get("title") or e.get("description") or "")[:140],
        })
    return posts


def convert_upload(data):
    work = tempfile.mkdtemp(prefix="sc-")
    try:
        src, out = os.path.join(work, "upload"), os.path.join(work, "out.mp3")
        with open(src, "wb") as f:
            f.write(data)
        to_mp3(src, out)
        with open(out, "rb") as f:
            return f.read()
    finally:
        shutil.rmtree(work, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        print("[fetcher]", fmt % args, flush=True)

    def send(self, status, body, ctype, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def fail(self, e):
        self.send(e.status, json.dumps({"error": e.code, "message": e.message}).encode(), "application/json")

    def do_GET(self):
        if self.path == "/health":
            return self.send(200, b"ok", "text/plain")
        self.send(404, b"not found", "text/plain")

    def do_POST(self):
        if FETCH_KEY and not hmac.compare_digest(self.headers.get("X-Fetch-Key") or "", FETCH_KEY):
            return self.fail(Fail(401, "unauthorized", "Missing or wrong fetch key."))
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_UPLOAD:
            return self.fail(Fail(413, "too_big", "That file is over 100 MB."))
        body = self.rfile.read(n) if n else b""
        try:
            if self.path == "/audio":
                url = (json.loads(body or b"{}").get("url") or "").strip()
                if not url.startswith("https://"):
                    raise Fail(400, "bad_url", "Paste a full https:// link.")
                if is_youtube(url):
                    audio, info, caps = fetch_youtube(url)
                    if caps:
                        return self.send(200, json.dumps({"captions": caps, "meta": info}).encode(), "application/json")
                else:
                    audio, info = fetch_audio(url)
                meta = base64.b64encode(json.dumps(info).encode()).decode()
                return self.send(200, audio, "audio/mpeg", {"X-Meta": meta})
            if self.path == "/list":
                req = json.loads(body or b"{}")
                username = str(req.get("username") or "").strip().lstrip("@")
                if not username or not all(c.isalnum() or c in "._" for c in username) or len(username) > 30:
                    raise Fail(400, "bad_handle", "That doesn't look like a username.")
                limit = max(1, min(int(req.get("limit") or 20), 60))
                posts = list_profile(str(req.get("platform") or ""), username, limit)
                return self.send(200, json.dumps({"posts": posts}).encode(), "application/json")
            if self.path == "/convert":
                if not body:
                    raise Fail(400, "empty", "No file received.")
                return self.send(200, convert_upload(body), "audio/mpeg")
            self.send(404, b"not found", "text/plain")
        except Fail as e:
            self.fail(e)
        except subprocess.TimeoutExpired:
            self.fail(Fail(504, "timeout", "Downloading took too long. Try again, or upload the file."))
        except Exception as e:  # keep the server alive whatever happens
            self.fail(Fail(500, "internal", f"{type(e).__name__}: {e}"[:300]))


def exit_on_change():
    """On the Mac mini the code arrives by git (repo-sync): restart (launchd KeepAlive) when it changes."""
    import threading, time
    me, start = os.path.abspath(__file__), os.path.getmtime(os.path.abspath(__file__))
    def watch():
        while True:
            time.sleep(60)
            try:
                if os.path.getmtime(me) != start:
                    print("[fetcher] server.py changed, restarting", flush=True)
                    os._exit(0)
            except OSError:
                pass
    threading.Thread(target=watch, daemon=True).start()


if __name__ == "__main__":
    if os.environ.get("RESTART_ON_CHANGE"):
        exit_on_change()
    host, port = os.environ.get("HOST", "0.0.0.0"), int(os.environ.get("PORT", "8080"))
    print(f"[fetcher] listening on {host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()
