# How many popular TikTok scripts are AI-written? (2026-11-29)

**About 3 in 10 popular talking TikToks in informational and story niches have a fully AI-written script
(30%, 95% CI 27–35%). 37% are at least partly AI (33–41%).** The share is the same for reels with 10k,
100k and 1M+ views.

541 reels, one per creator, all posted in the last 120 days with at least 10,000 views (median ≈ 335k).
Speech was transcribed with Whisper, and the first 150 words of each went to Pangram (`pangram-4`). The
whole study, including the pilot and the controls, cost $54.05 in Pangram credits. Runner: `cli/study.py`;
data in `study/data/` (gitignored).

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
