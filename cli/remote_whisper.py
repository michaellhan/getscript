"""Whisper on the Mac mini: `study.py transcribe` (and `aicheck`) send audio there instead of loading the model here.

Why: on 2026-11-29 the user's 16 GB MacBook locked up from memory overload; `study.py transcribe ../study/pilot`
reached 2.6 GB and was paused four times by the memory guard before the crash. The Mac mini (16 GB M4, never
sleeps) runs this kind of work now, as it does for edit-engine's renders. Access: `ssh mini-lan` (LAN), then
`ssh mini` (Tailscale), user michaelhan, key ~/.ssh/id_ed25519.

`Worker()` starts one ssh session running cli/remote/worker.py on the mini under its `heavy` queue (or straight
away, heavy=False, for one-off checks: the 4-bit model stays well under 1.5 GB). The model loads once; each
`transcribe(path)` rsyncs one audio file up, sends its name, and reads back {"text", "language"} from the same
aicheck.transcribe_inprocess code that runs locally (aicheck.py is synced up each time). Closing the worker (or
this process dying) closes ssh stdin and the worker exits.

AICHECK_REMOTE: ssh hosts tried in order (default "mini-lan,mini"); "off" = always local. When no host answers,
`Worker.start()` returns None and callers transcribe locally as before.
"""
from __future__ import annotations

import hashlib
import json
import os
import shlex
import subprocess
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
REMOTE_DIR = "scriptcheck-remote"  # under the mini's home
SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=30",
            "-o", "ServerAliveCountMax=10"]
OFF = {"0", "off", "local", "no", "false", "none", ""}


def log(msg):
    print(f"· {msg}", file=sys.stderr, flush=True)


def hosts():
    raw = os.environ.get("AICHECK_REMOTE", "mini-lan,mini").strip()
    return [] if raw.lower() in OFF else [h.strip() for h in raw.split(",") if h.strip()]


def _ssh(host, cmd, **kw):
    return subprocess.run(["ssh", *SSH_OPTS, host, cmd], capture_output=True, text=True,
                          stdin=subprocess.DEVNULL, **kw)


def _rsync(*args):
    r = subprocess.run(["rsync", "-a", "-e", "ssh " + " ".join(SSH_OPTS), *args], capture_output=True, text=True,
                       stdin=subprocess.DEVNULL)
    if r.returncode != 0:
        raise OSError(f"rsync failed: {r.stderr.strip()[-300:]}")


class Worker:
    def __init__(self, model, heavy=True):
        self.model, self.heavy = model, heavy
        self.host = self.proc = None
        self.job = f"{REMOTE_DIR}/jobs/{uuid.uuid4().hex[:10]}"

    def start(self):
        """Connect and start the worker; self on success, None when no host answers (transcribe locally)."""
        for h in hosts():
            try:
                if _ssh(h, f"mkdir -p {self.job}", timeout=20).returncode != 0:
                    continue
                _rsync(str(HERE / "remote") + "/", f"{h}:{REMOTE_DIR}/tools/")
                _rsync(str(HERE / "aicheck.py"), f"{h}:{REMOTE_DIR}/tools/aicheck.py")
            except (OSError, subprocess.TimeoutExpired) as e:
                log(f"mini {h}: {e}")
                continue
            cmd = ["/bin/bash", f"{REMOTE_DIR}/tools/worker.sh", "1" if self.heavy else "0", self.model]
            self.host = h
            self.proc = subprocess.Popen(["ssh", *SSH_OPTS, h, " ".join(shlex.quote(c) for c in cmd)],
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
            log(f"transcribing on the Mac mini ({h}); AICHECK_REMOTE=off transcribes here")
            return self
        if hosts():
            log("no Mac mini answers ssh; transcribing here")
        return None

    def transcribe(self, audio):
        """{"text", "language"} for one audio file. Raises OSError if the connection is gone."""
        audio = Path(audio)
        name = hashlib.sha1(str(audio.resolve()).encode()).hexdigest()[:12] + audio.suffix
        _rsync(str(audio), f"{self.host}:{self.job}/{name}")
        self.proc.stdin.write(json.dumps({"audio": f"{self.job}/{name}"}) + "\n")
        self.proc.stdin.flush()
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise OSError(f"lost the Mac mini worker on {self.host} (exit {self.proc.poll()})")
            if line.startswith("{"):
                break
        r = json.loads(line)
        if "error" in r:
            raise RuntimeError(r["error"])
        return r

    def close(self):
        if self.proc:
            try:
                self.proc.stdin.close()
                self.proc.wait(timeout=60)
            except (OSError, subprocess.TimeoutExpired):
                self.proc.kill()
            _ssh(self.host, f"rm -rf {self.job}", timeout=60)
            self.proc = None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
