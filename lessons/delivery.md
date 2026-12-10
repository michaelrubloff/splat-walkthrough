# Lessons: delivery and versions

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Delivery

- **[youtube] YouTube upload spec.**
  - H.264 High 4:2:0 with a closed 15-frame GOP, 2 B-frames, faststart, and BT.709 in the SPS.
  - Audio: AAC-LC 384 kbps, 48 kHz.
  - Bitrate: 80, 120 or 160 Mbit/s for 4K, 6K or 8K.
  - Two files: one with subtitles burned in, and one clean, uploaded with the SRT as captions. A film with no
    voiceover has no `tts/subs.ass`: it gets the clean file only (scan 5).
  - *Enforced: `youtube*.py`; `vidqa`.*
- **[versions] Every change after approval is a new version.**
  - The vN master leads to mixvo, then the share copy, then the 4K, each named vN.
  - Diff the new master against the last approved one over the whole video, declaring the shots you meant to
    change (`vidqa --ref <old> --expect <ranges> --psnr-min 40`). That proves the change is local before the big
    files are re-made. For scan 2, v8 against v7: outside the patched shots, 673 frames were identical and the
    rest stayed at 41.3 dB or better.
  - If a fix changes the film's length, diff only the part before the change (`stages/5-fixes.md` step 2) and
    tell the user.
  - After a fix, the reviewer approves the 1080p share copy before any high-res file is delivered, unless they
    said not to wait (SKILL.md, Stage 5). Re-make every size that was already delivered.
  - *Enforced: `vidqa --expect`.*
- **[version-names] High-res files carry their version.** Scan 2: the v8 4K render overwrote the delivered v7
  4K files, because `youtube4k.py` named its outputs without a version.
  - Rule: `youtube4k.py --res <size> --version v<N>` writes `out/<name>_v<N>_youtube_<size>.mp4`. Keep the
    previous version's files until the reviewer has the new ones.
  - *Enforced: habit (SKILL.md, Stage 4).*

- **[encode-dupes] Re-encodes repeat near-still frames.** The 16 Mbit/s 1080p deliveries showed 3 "repeated
  frames" each, at different frames, while the master had none. Check repeated frames on the master.
  - *Enforced: `vidqa` (says so at low bitrates).*
- **[subs-ref] Check a subtitled high-res file against the clean one.** `vidqa --ref` of a subtitled 4K against the
  subtitled 1080p failed on the 1080p's 16 Mbit/s compression, not the 4K. Compare the clean 4K with the master,
  then the subtitled 4K's picture above the caption band with the clean 4K (48 dB here), and look at one caption.
  - *Enforced: habit.*
