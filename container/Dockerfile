# getscript fetcher: yt-dlp (with curl_cffi, which Instagram's logged-out path needs) + ffmpeg.
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Instagram changes often; every redeploy picks up the newest yt-dlp.
ARG YTDLP_BUST=1
# deno: the JS runtime yt-dlp needs to solve YouTube's player challenges.
RUN pip install --no-cache-dir -U "yt-dlp[default,curl-cffi]" deno
WORKDIR /app
COPY server.py .
EXPOSE 8080
CMD ["python", "-u", "server.py"]
