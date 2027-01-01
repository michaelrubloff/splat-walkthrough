# Arrange a film in Blender 5.3

This local companion gives you a camera path, movable waypoints and subjects, and a separate scene for timing.
Blender's picture is a guide. Check the exact film in the review window.

## Open your film

1. Use a local extension ZIP. To build one yourself, run the following from the repository folder with Python 3.11 or later.
   Choose a new filename.

   ```sh
   python -I blender/build_zip.py splat_walkthrough_link.zip
   ```

2. In Blender 5.3, use **Preferences → Add-ons → Install from Disk** and select that ZIP. Enable **Splat Walkthrough**.
   The extension uses local files. It has no network permission.
3. From the repository folder, export a film. Replace the quoted example paths throughout this page with your own.

   ```sh
   node review/review.mts exchange export "my film"
   ```

4. In the 3D Viewport press **N** to open the sidebar. Under **Walkthrough**, click **Open Film** and select
   `my film/review/out/exchange.json`. Keep this original file in place. Each import creates two new scenes and
   preserves the previous scene. Save a new Blender file to keep this arrangement.
5. Optional [**Load Scan**](#scan-limits) opens the first place's local PLY, usually `my film/public/scene.ply`.
   Select the exact file from that film. The extension checks the name and format, then applies the film's transform.

## Arrange the walk

Use the scene selector to find **Walkthrough**. Frame 0 is the first frame. Use the camera view to check framing.
The camera is locked and baked at export. Only edits to the following controls go back.

- **Circles** are waypoints. Move them on the ground with **G**, then **Shift Z**. On a selected waypoint you can
  change **Dwell** in seconds and **Speed** in meters per second when available. A zero in an empty speed slot keeps
  the film's own default. Computed coordinates stay locked.
- **Spheres** are subject points. Move them to change where the walker looks.
- Switch to the **Walkthrough timing** scene and open the **Video Sequencer**. Move a green strip to change its
  time. A strip tied to a stop keeps its tie. The right edge can move separately only when the film stores that
  end time. Gray strips follow the walk or another cue. Some entries share a time, so keep their edges together.
  Strip colors and channels are guides. They never become part of your film.

Keep the original controls and strips. You may rename them. An added copy or a deletion stops the return.
Do not animate or parent the points. Moving points or strips leaves the baked camera out of date.

## Send changes back

Return to **Walkthrough**, open the sidebar, click **Send Back** and choose a new local JSON filename.
The suggested name is `exchange.returned.json` beside the export. Existing files are protected.
This saves numbers and their original values, leaving your project untouched.

Check the proposed changes from the repository folder.

```sh
node review/review.mts exchange import "my film" --file "my film/review/out/exchange.returned.json"
```

Only after reviewing the list, repeat the command with `--apply` to update your film. Review builds a temporary film
first and checks for conflicts. Check the route, focus and effect timing again. The [Review guide](../review/README.md)
explains the backup and checks. Export again and open that new exchange to refresh the camera and timing.

## Scan limits

Blender 5.3's native Gaussian splat PLY import is required for the optional scan. Other places, effects, sound,
graphics and camera processing stay in the film. This version works with existing points and source numbers only.
There is no live connection. Saving the return requires a folder that supports hard links.

## Local check without installing

With Blender 5.3 on your path, run this from the repository folder. The test uses a temporary copy of the sample
exchange and five synthetic splats. It opens a saved test file, checks the returned edits and removes its test folder.

```sh
blender -b --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python blender/check_headless.py
```

This check runs without a window or render. Viewport quality and performance on large scans still need testing.
