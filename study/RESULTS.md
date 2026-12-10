# How many popular TikTok scripts are AI-written? (2026-11-29)

**About 3 in 10 popular talking TikToks in informational and story niches have a fully AI-written script
(30%, 95% CI 27–35%). 37% are at least partly AI (33–41%).** The share is the same for reels with 10k,
100k and 1M+ views.

541 reels, one per creator, all posted in the last 120 days with at least 10,000 views (median ≈ 335k).
Speech was transcribed with Whisper, and the first 150 words of each went to Pangram (`pangram-4`). The
whole study, including the pilot and the controls, cost $54.05 in Pangram credits. Runner: `cli/study.py`;
data in `study/data/` (gitignored).

## Trend: 0% in 2023 → 30% now (2026-12-09)

The same creators' back catalogs, one period at a time. 93 posts per period (92 in 2024 after one song was
excluded), 10k+ views, 15s+, spread round-robin over creators (54 creators in 2023, 69 in 2024, 93 in 2025
and 2026 H1), transcribed (first 90 s) and checked exactly like the main sample. Runner: `cli/pick_trend.py`
→ `study/trend.jsonl` (800 downloaded, 516 with 80+ English words) → balanced pick `study/trend_ids.txt`.
Pangram ≈ $28.60 (bulk), so the whole study is now ≈ $82.65.

| Period | n | Fully AI | AI or part AI |
|---|---|---|---|
| Before ChatGPT (control) | 109 | 0% (0–3%) | 0% (0–3%) |
| 2023 | 93 | **0%** (0–4%) | 3% (1–9%) |
| 2024 | 92 | **4%** (2–11%) | 5% (2–12%) |
| 2025 | 93 | **13%** (8–21%) | 16% (10–25%) |
| Jan–Jun 2026 | 93 | **24%** (16–33%) | 26% (18–36%) |
| Last 120 days (main sample) | 541 | **30%** (27–35%) | 37% (33–41%) |

All 48 flagged trend transcripts were read by hand; 1 (song lyrics) is excluded.

**Both new accounts and switching.** Posts by creators whose main-sample reel is AI-written: 0 of 9 flagged
in 2023, 3 of 12 in 2024, 6 of 16 in 2025, 15 of 24 in 2026 H1. Creators whose main-sample reel is human:
0 of 78, 1 of 75, 6 of 74, 6 of 67. Those creators also make up a growing share of each period (10% of
posts in 2023, 26% in 2026 H1). Small numbers: directional.

**Caveat: it looks back from today.** Creators were chosen for being popular in late 2026, and most
accounts are new (only 59 of the 549 posted in 2022), so early periods draw on fewer, older creators. It
shows what today's popular creators posted over time, not what was popular in 2023. A fixed panel of
creators present in all four periods is only 11, too few to report.

## By format, and a hashtag top-up (2026-12-10)

Per-hashtag samples are thin (8–30 reels), so the page groups hashtags into formats (main sample only,
`FORMATS` in `study/build_page.py`):

| Format | n | Fully AI |
|---|---|---|
| Faceless stories (redditstories, scarystories, movierecap) | 65 | **58%** (46–70%) |
| Health & fitness | 55 | 38% (27–51%) |
| Facts (psychology, history, science, space, conspiracy…) | 143 | 35% (28–43%) |
| Advice & self-help | 104 | 29% (21–38%) |
| Money | 83 | 17% (10–26%) |
| On camera (true crime, cooking, storytime) | 91 | **13%** (8–22%) |

Three quotable hashtags were topped up to ~40 reels each (group `tagboost`, `study/tagboost.jsonl`,
`study/tagboost_ids.txt`): logged-in tag pages this time (scrolling gives ~150 posts, logged out gives
~40), last 120 days, 10k+ views, one per creator, never a creator already in the main sample. These count
in the hashtag tiles only, not in the 541 or the formats. Pangram $3.84. 2 of 21 flagged were not scripts
(a Whisper loop, bodycam audio) and are excluded.

| Hashtag | Before (main sample) | After top-up |
|---|---|---|
| #psychologyfacts | 20 of 26 (77%) | **31 of 40 (78%, 62–88%)** |
| #redditstories | 18 of 24 (75%) | **21 of 40 (52%, 37–67%)**, 5 more part AI |
| #truecrime | 0 of 21 | **1 of 38 (3%, 0–13%)**; the one is a Hulu review, not a case |

#redditstories was overstated by the small sample; #psychologyfacts holds.

## Headline

| Views | n | Fully AI | AI or part AI |
|---|---|---|---|
| 10k–100k | 148 | 36% (29–44%) | 39% (31–47%) |
| 100k–1M | 264 | 27% (22–33%) | 36% (30–42%) |
| **1M+** | **127** | **32% (25–41%)** | **39% (31–47%)** |
| All | 541 | **30% (27–35%)** | **37% (33–41%)** |

"Fully AI" means Pangram's verdict was "AI Generated". "Part AI" means "AI Detected" or "AI Assisted".
Brackets are 95% Wilson intervals.

## Controls (the detector works on transcribed speech)

| Set | n | Flagged AI |
|---|---|---|
| Pre-ChatGPT posts (before 2022-11-30) by @history, Hank Green, astro_alexandra, Humphrey Yang, Her First $100K | 33 | **0** |
| Pre-ChatGPT posts by 40 creators from this sample (up to 4 each, any size of account, same niches) | 76 | **0** (1 "Mostly Human") |
| **All pre-ChatGPT speech** | **109** | **0** (95% upper bound ≈ 3.4%) |
| AI-written reel scripts (Claude), voiced with TTS, then transcribed | 20 | **20** (95% lower bound ≈ 84%) |

## By niche (n per tag is small, so read these as directional)

Most AI: **#psychologyfacts 77%** fully AI (26 reels), **#redditstories 75%** (24), **#scarystories 57%**
(74% incl. part AI, 30), **#historyfacts 52%** (23), **#healthtips 50%** (18), #relationshipadvice 43%,
#sciencetok 41%, #parenting 40%.

Least: #truecrime 0 of 21, #funfacts 0 of 17, #cookinghacks 5%, #moneytok 7%, #motivation 8%,
#investing 13%.

The pattern is faceless, formulaic formats: "psychology says" explainers, first-person Reddit-style stories,
horror narration and numbered history listicles. Formats where a creator talks on camera about their own life
or work (true crime, cooking, investing) come out mostly human.

## How the sample was drawn

1. Logged-out top pages of 29 TikTok hashtags covering facts, history, science, psychology, true crime, Reddit
   and scary stories, money, entrepreneurship, self-improvement, relationships, health, fitness, nutrition,
   recipes, life hacks, tech, movie recaps, conspiracy, space, careers and parenting.
2. Posts from the last 120 days, at most one per creator, with at least 10k views.
3. 977 reels were transcribed (first 90 seconds). Of the 904 in English, 566 had 80 or more spoken words
   (the rest were music or text-on-screen). 549 of those were checked, one per creator.
4. Every one of the 209 flagged transcripts was read by hand. 8 that weren't a spoken script (4 Whisper
   garbage, 4 songs) are excluded (`study/excluded.json`), leaving 541.

## Caveats

- **The niches are chosen, not random.** These are informational and story niches, where scripts matter.
  Dance, comedy and vlogs would pull the share down. The claim is about *talking* reels in these niches.
  Counting every English reel sampled, including music-only ones, as human, it's still at least 201 of 904
  (22%).
- **Not a real For You feed.** Hashtag top pages lean toward posts TikTok is already promoting.
- **TikTok only.** Instagram has no logged-out hashtag pages.
- **The false-positive control is 109 posts from 45 creators.** It rules out a false-positive rate above
  ~3.4%, so it can't explain a 30% rate, but it doesn't prove the rate is zero. Only 53 of the 549 sampled
  creators were posting before ChatGPT (most of these accounts are newer), and only 76 of their 193 old
  posts had 80+ spoken words. One likely false positive is known: a finance creator flagged here whose
  10-video account scans come out 0/10 on TikTok and 1/10 on Instagram.
- **"AI-written" ≠ "fake".** Many of these are TTS narrations of AI-written stories. A creator may also
  have used AI to tidy a script they wrote, which is why the part-AI verdicts are reported separately.
- The first 150 words decide each verdict. The 51 pilot reels used full transcripts; all others used the
  first 90 seconds of audio. Either way Pangram saw the same first 150 words.

Pilot write-up (the first 100 checks): `study/PILOT.md`.
