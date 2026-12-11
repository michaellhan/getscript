#!/usr/bin/env bash
# Deploys scriptcheck. Usage: scripts/deploy.sh [page|api|all]   (default: all)
#   page  copies site/ into michaellhan/michaellhan.github.io (folder scriptcheck/) and pushes;
#         GitHub Pages serves it at https://www.michael-han.com/scriptcheck/ about a minute later.
#   api   `wrangler deploy` of the Worker behind /scriptcheck/api/*. The container (yt-dlp + ffmpeg)
#         is rebuilt only when container/ changed since the last deploy from this machine; otherwise
#         it uses --containers-rollout=none (no Docker, much faster).
# Then pushes this repo. Refuses to run with uncommitted changes in what it ships (site/ for page;
# the Worker and container for api), since the page's cache-busting version is the commit. Other
# uncommitted files (e.g. a sample batch another session is running) don't block it.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
WHAT="${1:-all}"
cd "$HERE"
case "$WHAT" in
  page) SHIPS=(site) ;;
  api) SHIPS=(worker.js wrangler.jsonc container package.json) ;;
  *) SHIPS=(site worker.js wrangler.jsonc container package.json) ;;
esac
git diff --quiet HEAD -- "${SHIPS[@]}" || { echo "Commit your changes to ${SHIPS[*]} first; not deploying."; exit 1; }
VER="$(git rev-parse --short HEAD)"

deploy_page() {
  WORK="$(mktemp -d)"
  trap 'rm -rf "$WORK"' RETURN
  # Blobless, shallow, sparse: fetches only the scriptcheck/ folder, not the whole site.
  git clone -q --depth 1 --filter=blob:none --sparse https://github.com/michaellhan/michaellhan.github.io.git "$WORK/site"
  git -C "$WORK/site" sparse-checkout set --no-cone /scriptcheck/ /getscript/
  rm -rf "$WORK/site/scriptcheck"
  mkdir -p "$WORK/site/scriptcheck"
  cp -R "$HERE/site/." "$WORK/site/scriptcheck/"
  # Cloudflare caches .js/.css/.json for hours: tag each with the commit so every deploy loads fresh.
  sed -E -i '' "s#(style\.css|app\.js)\?v=[^\"]*#\1?v=$VER#g" "$WORK/site/scriptcheck/index.html"
  sed -E -i '' "s#samples\.json\?v=[^\"]*#samples.json?v=$VER#g" "$WORK/site/scriptcheck/app.js"
  # The study page (study/): its css/js and data.json the same way.
  sed -E -i '' "s#(style\.css|study\.css|study\.js)\?v=[^\"]*#\1?v=$VER#g" "$WORK/site/scriptcheck/study/index.html"
  sed -E -i '' "s#data\.json\?v=[^\"]*#data.json?v=$VER#g" "$WORK/site/scriptcheck/study/study.js"
  # /getscript/: the same page in script mode (scripts/getscript-page.mjs), assets from /scriptcheck/.
  mkdir -p "$WORK/site/getscript"
  node "$HERE/scripts/getscript-page.mjs" "$WORK/site/scriptcheck/index.html" > "$WORK/site/getscript/index.html"
  cd "$WORK/site"
  git add -A scriptcheck getscript
  if git diff --cached --quiet; then
    echo "Page already up to date."
  else
    git commit -q -m "scriptcheck/getscript: deploy $VER"
    git push -q origin HEAD:main
    echo "Page deployed; https://www.michael-han.com/scriptcheck/ and /getscript/ update in about a minute."
  fi
  cd "$HERE"
}

deploy_api() {
  [ -d node_modules ] || npm install --silent
  HASH="$(git rev-parse HEAD:container)"
  if [ "$(cat .deployed-container 2>/dev/null)" = "$HASH" ]; then
    npx wrangler deploy --containers-rollout=none
  else
    docker info >/dev/null 2>&1 || { echo "container/ changed: start Docker for the container build."; exit 1; }
    npx wrangler deploy
    echo "$HASH" > .deployed-container
    # A fetcher that's awake keeps the old image until it sleeps: stop it so the next request
    # starts the new one (an in-flight download fails and its check can be retried).
    [ -s .admin_token ] && curl -s -X POST -H "x-admin-token: $(cat .admin_token)" \
      https://www.michael-han.com/scriptcheck/api/admin/restart-fetcher && echo " (fetcher restarted)"
  fi
}

case "$WHAT" in
  page) deploy_page ;;
  api) deploy_api ;;
  all) deploy_api; deploy_page ;;
  *) echo "usage: scripts/deploy.sh [page|api|all]"; exit 1 ;;
esac
git push -q && echo "Pushed → $(git remote get-url origin)" || echo "(not pushed: no remote yet)"
