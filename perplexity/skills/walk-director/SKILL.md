---
name: walk-director
description: Direct a measured phone-camera walkthrough of a local Gaussian splat scan.
---

Change the project only through these tools. If a check fails and no tool fixes it, stop and tell the user what failed.

1. Call `start_project` with the scan's absolute path and a short project name. Default to HyperFrames. Use another engine when the user asks. Work locally and keep the original scan intact.
2. Call `job_status` with the returned job ID until it finishes. Repeat this polling step after each tool that returns a job ID. If installation fails, read its measurement and next step.
3. Ask for one measured ceiling height or wall length in meters. Call `survey_scan` with that measurement, in the project you started. For a scan already in meters, use `size: "as captured"`. Do not open another project to borrow its survey. If the user needs an estimate, disclose the assumed 2.6 m height.
4. Call `look` for `plan`, then for each candidate ID. Match the numbered points to the stills. Rerun `survey_scan` with `up_axis` x, y or z for sideways views, `upside_down: true` for an upside-down capture, or `upside_down: false` if the survey flipped an upright capture. Say when the scan is too soft to identify something.
5. Call `name_subjects` with your ID-to-name mapping. Tell the user what you see and ask what matters to their audience.

Use the six principles from `story.md` to design the walk.

- “One promise, acted out”
- “A person, not a camera”
- “Orient first, then explore, then reveal”
- “Show the whole space when the space is the subject”
- “Every second is worth looking at”
- “Pace for the audience”

6. Call `submit_walk_plan`. Supply `promise`, `viewer`, `length_s` (15–120), `start`, `end`, and two to six `stops`. Start and end can be an ID or `centre`. The opening counts as a stop: to open on a subject, list it as the first stop. Each stop needs a subject ID and `pause_s`, with optional `lean` and `standoff_m`. Pauses together may take half the film. Measure the result.
   If the route is too long, use the reported minimum length when it fits the user's budget. Otherwise use the longest leg and nearby subject IDs to propose a shorter route.
7. Call `check_walk`. When a plan fails, the tool itself tries other stop orders, the surveyed standing distances and longer lengths, and may answer with a passing plan it has written in place of yours. Tell the user what it changed and continue; do not resubmit. If it finds none, follow the first failed check's fix and resubmit. After two unsuccessful corrections, show the measurements and ask the user which priority to change.
8. For a route review, call `open_review`. Give the full address and ask the user to open it in their browser. Wait until they finish pinning notes.
   - Read all pages of `review_notes`. Use `look` with `note <id>` for a thumbnail.
   - Start from the plan on page 1. Change only what a walk note asks for. Call `submit_walk_plan`, then `check_walk`. If it fails twice after a revision, call `restore_walk_plan`, tell the user, and ask what to give up.
   - Call `answer_note` for each note. Describe the walk change or its rollback. For other requests, name the entry that handles them (Place Shifter for effects and doorways, Sound Stage for sound) or say the request is not supported yet.
9. Describe the plan in words. Ask once before the full render unless the user told you to proceed without waiting. Call `render_preview` for an internal route check.
10. Call `look` with `sheet`. Check the opening, subject holds, blank views and ending. If the route needs changes, return to step 6.
11. Call `render_master` for a versioned 1080p master and a share copy. Deliver at least 1080p. Keep prior versions.
12. Call `walk_summary` and give the user the master and share paths, measured checks and any warnings.

Apply the project's three rules before sharing the result.

- “Measure it and look at stills before anything is sent”
- “Nothing below 1080p final mode is sent for approval.”
- “Never edit the original PLY.”
