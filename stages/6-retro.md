# Stage 6: Retro (the project is not finished without it)

Part of the splat-walkthrough process. `SKILL.md` has the gates, "Working habits" and "Rules that don't bend";
this page has the steps of Stage 6. It is read when that stage begins.

Gates (as in `SKILL.md`):
- When the user signs off ("happy with this", "uploading"), run the retro: new lessons, promoted lessons, the records.
- Your lessons go in `lessons/my-lessons.md`. Do not write into `lessons/<topic>.md` or `lessons.md` unless
  `projects.local.md` has the line `maintainer: yes`.
- Other sessions may be working in the skill `[shared-skill]`: run `git -C <skill> status` before your first edit and
  again before committing; if it shows changes you did not make, stop and ask.

## Steps
When the user signs off ("happy with this", "uploading"):
1. Add every new lesson, in the same format as the shipped ones (`lessons.md` shows it), to `lessons/my-lessons.md`:
   under a `## <topic>` heading named after the topic file it belongs with (`## walk`, `## sound`), and its one
   line (`- [tag] rule (topic)`) to the index list at the top of that file. Make the file if it is not there. Do
   not write into `lessons/<topic>.md` or `lessons.md`: they are replaced by updates. Give a tag that no shipped
   lesson has. If a shipped lesson turned out wrong, write the correction as a lesson of your own that names its
   tag. (Only where `projects.local.md` has the line `maintainer: yes`: write into the topic file and the index in
   `lessons.md` directly, and the project row into `projects.md`.)
2. Promote lessons:
   - one that was broken twice, or that code can check, becomes a check in `preflight.py` or `vidqa.py`;
   - a lesson about what makes the film work becomes a principle in `story.md`, written so it holds for any capture;
   - a fix that every project needs goes into `core/` (or the engine's adapter), with no place, owner, person or
     artwork names in it. Then make a throwaway project from it for each engine the fix touches (`new_scan --engine
     <engine> --install`; a core fix touches them all) and check it: preflight with no FAIL, `npx tsc --noEmit`, and a
     2 s preview render. Delete each throwaway project as soon as its result is written down: a proof is its numbers
     and a few stills, not the folders that made them `[project-disk]`. A change to `src/phone.ts`, `src/track.ts` or `src/camera-sim.ts` that is not meant to change
     the picture is proved by rendering the same frames before and after and comparing them exactly (`[same-frames]`).
   These three change shipped files, so a later update can conflict with them: keep each change small, list it
   under `## Changes to shipped files` in `lessons/my-lessons.md`, and offer to prepare it for the skill's
   repository (`CONTRIBUTING.md`), with every name and path removed.
3. Fill in the project README's lessons section, and keep a short project note in auto-memory for that folder.
   The skill is the main record; memory only points to it.
4. Update `my-projects.md` (make it from the table in `projects.md` if it is not there; generic names only: "an
   apartment", "a shop"; no place names, owners, people, paths, or who the film was for) and `projects.local.md`:
   - add this project's row and what it added;
   - add your own backlog ideas under the table.
   The skill never depends on one capture: no capture becomes "the reference" for how a film should look or move.
5. Commit the skill folder (it is a local git repo; one commit per retro, naming the project), so its growth
   stays visible. Other sessions may be working in it `[shared-skill]`: run `git -C <skill> status` before your first
   edit and again before committing; if it shows changes you did not make, stop and ask. Stage the files you
   changed by path, then `git -C <skill> commit -m "Retro: <project>"`.
6. Offer the user one backlog item for the next scan.
7. Once the film is signed off, show the user what the project can give back and ask before deleting anything
   `[project-disk]`:

       python -I <skill>/tools/clean.py <project>                      # a dry run: what each category holds
       python -I <skill>/tools/clean.py <project> --caches --drafts --apply

   The tools rebuild local `--caches` when needed. Shared decoded captures stay available to other projects.
   For a separate dry run of captures last opened at least 30 days ago, use
   `python -I <skill>/tools/clean.py --shared-caches --older-than 30`.
   The `--drafts` are route checks and comparisons of a walk that is now approved. `--frames` (image
   sequences) and `--deps` (`node_modules`) are for a film that is finished: a sequence takes a render to make
   again, and `deps.py install` brings the engine back in a second while its install is still on the machine. The masters in `out/`, the voice, the scan and the review notes are never touched.

## The files the retro writes
| File | What it holds |
|---|---|
| `projects.md` | What a project record holds, and the skill's backlog of ideas. |
| `lessons/my-lessons.md`, `my-projects.md` | This copy's own lessons and its record of films. The retro (Stage 6) makes and fills them; the repository never ships them, so an update never conflicts with them. |
| `CHANGELOG.md`, `CONTRIBUTING.md` | What each version changed and what to do after updating; how to send a lesson or a fix back. |
| `projects.local.md` | Your machine only, never published: each project's folder, and optional settings: `venv:` (the tools' Python), `tts-venv:` (the voice venv new projects link) and, only when it is not the one on the PATH, `ffmpeg:` (the ffmpeg the tools use). |
