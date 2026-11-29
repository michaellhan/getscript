"""Runs ON THE MAC MINI (cli/remote/worker.sh): one JSON line per audio file on stdin -> one JSON result line.

{"audio": "<path under the mini's home>"} in, {"text", "language"} or {"error"} out, from aicheck's own
transcribe_inprocess (synced next to this file), so the result matches a local run. The model loads once and
stays loaded. Exits at stdin EOF (the MacBook side closed or went away). Each audio file is deleted after use.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aicheck  # noqa: E402

out = sys.stdout
sys.stdout = sys.stderr  # anything mlx/whisper prints must not mix with the result lines
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    path = os.path.expanduser("~/" + json.loads(line)["audio"])
    try:
        r = aicheck.transcribe_inprocess(path)
    except Exception as e:  # noqa: BLE001 - report it, keep serving the batch
        r = {"error": f"{type(e).__name__}: {e}"[:500]}
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    out.write(json.dumps(r) + "\n")
    out.flush()
