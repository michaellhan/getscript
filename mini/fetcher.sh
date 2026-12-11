#!/bin/bash
# getscript's YouTube fallback fetcher on the Mac mini (launchd local.getscript.fetcher).
# The Worker sends YouTube links here when the Cloudflare container is blocked; the tunnel
# (local.getscript.tunnel, ~/.cloudflared/getscript.yml) maps getscript-fetch.michael-han.com
# to this loopback port. Requests must carry the key in ~/.getscript-fetch-key (Worker secret MINI_FETCH_KEY).
export PATH=/opt/homebrew/bin:/usr/bin:/bin
export HOST=127.0.0.1 PORT=8767 RESTART_ON_CHANGE=1
export FETCH_KEY="$(cat "$HOME/.getscript-fetch-key")"
exec /opt/homebrew/bin/python3 -u "$HOME/projects/ai/getscript/container/server.py"
