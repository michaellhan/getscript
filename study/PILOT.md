# Pilot: how many TikTok scripts are AI-written? (2026-11-29)

100 Pangram checks, $9.95 total. Speech was transcribed locally with Whisper (large-v3-turbo, 4-bit), and
the first 150 words of each script went to Pangram (`pangram-4`). Data: `study/data/` (gitignored), runner:
`cli/study.py`. Verdicts are Pangram's own headline: "AI Generated" = AI, "AI Detected" = part AI.

## Results

| Set | What it is | n | Flagged AI | Reading |
|---|---|---|---|---|
| Human baseline | Posts from before ChatGPT (before 2022-11-30) by @history, Hank Green, astro_alexandra, Humphrey Yang, Her First $100K | 33 | **0** | No false positives on transcribed speech (95% upper bound ≈ 11%) |
| AI, read aloud | 16 AI-written reel scripts (Claude), voiced with macOS TTS, then transcribed | 16 | **16** | Detection survives speech → text (95% lower bound ≈ 79%) |
| Current sample | Recent posts from 5 TikTok hashtag pages, one per creator, ≥ 80 spoken words | 50 | **17** (13 fully, 4 partly) | **34% at least partly AI** (95% CI ≈ 22–48%) |

By hashtag (small n, directional only): #historyfacts 5 of 8, #storytime 5 of 14, #personalfinance 3 of 9,
#cookinghacks 3 of 12, #motivation 1 of 7.

The AI-flagged reels look like what you'd expect on a skim: "10 things… the last one will…" history
listicles, Reddit-style first-person storytime, and confident finance one-liners.

## Caveats (they belong in any write-up)

- **Sampling.** Logged-out hashtag top pages, not a real For You feed, and only 5 hashtags. Popular posts
  are over-represented.
- **Selection by speech.** 29 of 80 sampled reels had under 80 spoken words (music, captions only) and were
  skipped, so this is the share of *talking* TikToks, not of all TikToks.
- **Baseline creators are big, polished accounts.** The false-positive rate on amateurs' rambling speech is
  untested.
- **Synthetic set is one model and one TTS engine.** It doesn't cover scripts written with ChatGPT or Gemini,
  human-edited AI scripts, or real ElevenLabs voices. 4 of the 20 weren't checked (budget cap).
- **Whisper garbage.** One 9-minute cooking video came out as word salad with CJK characters, and Pangram
  called it AI. It's excluded, and `study.py` now skips garbled transcripts automatically. Worth a manual
  look at every flagged transcript in the full study.
- **"Written by AI" ≠ "fake".** A creator can use AI to tidy a script they wrote. Pangram's "AI Detected"
  (part AI) cases are reported separately for that reason.

## Next

1. Send this to Max Spero with an ask for research credits to run the full study (~600 reels, 6 hashtags,
   plus a 2022→2026 trend from creators' back catalogs).
2. Fix the sampling before scaling: more hashtags, deeper scrolling, and a For You sample from a fresh account.
3. Add amateur pre-2022 speakers to the baseline, and ChatGPT/Gemini scripts with ElevenLabs voices to the
   synthetic set.
