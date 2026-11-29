#!/bin/bash
# Runs ON THE MAC MINI, started by cli/remote_whisper.py over ssh:  worker.sh <use_heavy 1|0> <whisper model>
# Builds ~/scriptcheck-remote/venv-<hash of requirements.txt> once (under lockf), then runs worker.py, under the
# mini's `heavy` queue when asked. ffmpeg comes from Homebrew (mlx-whisper decodes audio files with it).
set -euo pipefail
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT="$HOME/scriptcheck-remote"
T="$ROOT/tools"
h=$(shasum "$T/requirements.txt" | cut -c1-16)
venv="$ROOT/venv-$h"
if [[ ! -f $venv/.ok ]]; then
  lockf "$ROOT/.venv.lock" /bin/bash -c "
    set -e
    [[ -f '$venv/.ok' ]] && exit 0
    echo 'remote: building the whisper venv $h' >&2
    rm -rf '$venv'
    /opt/homebrew/bin/python3.12 -m venv '$venv'
    '$venv/bin/pip' install -q --disable-pip-version-check -r '$T/requirements.txt' >&2
    touch '$venv/.ok'"
fi
export AICHECK_WHISPER_MODEL="$2"
if [[ $1 == 1 ]]; then
  exec heavy "$venv/bin/python" "$T/worker.py"
fi
exec "$venv/bin/python" "$T/worker.py"
