# Stage 4: Masters and high-res files

Part of the splat-walkthrough process. `SKILL.md` has the gates, "Working habits" and "Rules that don't bend";
this page has the steps of Stage 4. It is read when that stage begins.

Gates (as in `SKILL.md`):
- A FAIL is never delivered `[pixel-radius]` `[dips-not-mean]`.
- Always pass `--version` to `youtube4k.py` (HyperFrames, PlayCanvas: `v<N>` in the `--out` name): never overwrite
  high-res files the user may have.
- Files over 30 MiB stay on disk. Give the user their full local paths.

## Steps
- Render masters in BT.709 at CRF 10–12 `[colorspace]` (Remotion: with PNG frames).
- Render and encode the high-res files with `tools/youtube4k.py --res 4K --version v<N>` (or `6K` / `8K`)
  `[youtube]` (Remotion; in a HyperFrames or PlayCanvas project render the high-res master with
  `hf_render.py --out out/<name>_v<N>_master_4k.mp4 --res 4K --crf 10`, or the same with `pc_render.py`).
  Always pass `--version` to `youtube4k.py`, and put `v<N>` in the `--out` name of the other two: without it, the
  render overwrites the last files of that size, which may be the ones the user already has. A film with no
  voiceover gets the clean file only, and `--no-brand` leaves the branding layer out. Then check every size against
  the approved 1080p master (36 dB applies to all):
      python -I tools/shotqa.py out/<name>_v<N>_youtube_4K.mp4 -- --ref out/<name>_master_v<N>.mp4 --frames <N>
  (vidqa with those options, plus the pop check and a contact sheet; open the dip crops it lists. In HyperFrames
  and PlayCanvas the file to check is `out/<name>_v<N>_master_4k.mp4`.)
- A FAIL is never delivered `[pixel-radius]` `[dips-not-mean]`.
- Files over 30 MiB stay on disk. Give the user their full local paths.

## Before you send (from the earlier stages)
- When you send or name files, say which is which: the master is the full-quality film to keep and edit from; the
  share copy is the same film compressed under 30 MiB, for review only.
- A project made before this tool existed has no `tools/shotqa.py`: copy it from `<skill>/core/tools/`.
- People frozen in the capture who may not appear: the check before every send projects them into every frame; a
  contact sheet is not that check `[frozen-people]` (`lessons/walk.md` has the method).
