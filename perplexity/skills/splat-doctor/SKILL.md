---
name: splat-doctor
description: Investigate a Gaussian splat walkthrough or scan using local measurements and reversible repairs.
---

# Splat Doctor

Change the project only through these tools. If a check fails and no tool fixes it, stop and tell the user what failed.

1. Ask which exact file the viewer watched, the time of the defect, and what it looked or sounded like. Distinguish the share copy, 1080p master and higher-resolution master. For a scan-only request, ask for the scan path and, if available, its measured ceiling height.
2. Call `diagnose` with the viewer's own words. Choose the row that fits the file and time. If the complaint has no match, ask for a concrete example. Say when the available checks cannot establish the cause.
3. For a scan, call `scan_stats`. Report the count, opaque-splat bounds, colors above white and scale spread. A concurrency warning means the model and renderer may exceed the available GPU memory.
4. For a scan report, call `report_card` with one measurement in metres (`ceiling_height_m` or `longest_wall_m`), or `size: "as captured"` for a scan already in metres. With no size given, disclose the assumed 2.6 m ceiling. Give the report's path, the measured dimensions and which candidate needs the greatest viewing distance.
5. After any tool returns a job ID, call `job_status` until it finishes. On failure, read the check and the suggested fix. If the job was lost, restart the named operation once.
6. For a film, call `measure_video` on the watched file. Include the approved reference when available. Read each measurement against its limit. A duplicate during a deliberate hold can be expected.
7. For a frame-specific complaint, call `open_project` on the project that produced the watched master. Ask for that project if the timeline and scan cannot be identified.
8. When a row calls for a visual inspection, call `look` on the reported frame and adjacent frames. At 30 fps, seconds times 30 gives the frame number. Describe what changes and where it appears. A still alone cannot establish a splat's depth.
9. For softness, call `open_project` first, then `measure_softness` with `at_s` set to the viewer's time in seconds. Quote the center blur at that time and at the softest time, in 1080p pixels, and say whether they coincide.
10. For a white patch, call `find_blotch` on the matching master. Specify the frame and a half-resolution box in x0,y0,x1,y1 order. Include colored surface around the patch. Compare the depths of the bright contributors and surrounding surface. If the result is inconclusive, try a view with more surface visible.
11. When the user wants a repair, call `patch_blotch` with the confirmed frame, box and master. Give the new clean PLY path, number recolored and before/after counts. Preserve the watched master for comparison.
12. Request a fresh render of the same cut through Walk Director. Once the new master exists, call `compare_videos` with the two exact paths and the expected change intervals in seconds. A frame below 40 dB outside those intervals needs investigation. Report the measured cause, repair, remaining warnings and paths to the evidence.
