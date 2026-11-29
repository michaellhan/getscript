#!/bin/bash
# List each TikTok creator's posts back to the start of 2022 (id|date|duration|views|title).
cd "$(dirname "$0")/../study/data/catalogs" || exit 1
for h in "$@"; do
  [ -s "$h.txt" ] && continue
  yt-dlp --flat-playlist --break-match-filters "upload_date>=20220101" --sleep-requests 1 \
    --print "%(id)s|%(upload_date)s|%(duration)s|%(view_count)s|%(title).80s" \
    "https://www.tiktok.com/@$h" > "$h.part" 2> "$h.err" && mv "$h.part" "$h.txt"
  echo "$h: $(wc -l < "$h.txt" 2>/dev/null || echo fail) posts, oldest $(tail -1 "$h.txt" 2>/dev/null | cut -d'|' -f2)"
done
