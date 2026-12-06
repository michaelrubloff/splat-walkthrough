# The review window

An interactive browser window for checking any `splat-walkthrough` project's walk, timeline, sound and pinned notes on your graphics card. It runs against Remotion, HyperFrames and PlayCanvas projects without modifying their render code.

## Install

Install its Node packages once (about 100 MB):

```
python tools/setup.py --review
```

Or install them directly in this folder:

```
npm ci
```

`tools/check_env.py` reports whether the review window is installed. If `review/node_modules` is missing, `review/review.mts` prints the install command and exits with code 1.

## Commands

Run from any folder, using Node 22.18+ (in the 22 line) or Node 24+. If `[project]` is omitted, it defaults to the current working directory.

### Open the window (`serve`)

```
node <skill>/review/review.mts [serve] [project] [--port <n>] [--res preview|1080p] [--no-open]
```

`serve` is the default subcommand and may be left out.

| Option | Default | What it does |
|---|---|---|
| `--port <n>` | `0` (any free port) | TCP port to listen on (`127.0.0.1` only). Fails with a clear message if the port is already in use. |
| `--res preview\|1080p` | `preview` | Canvas resolution: `preview` is 640x360 for 16:9 (scaled for other shapes in `SHAPE`); `1080p` draws at full 1080p. |
| `--no-open` | off | Print the local URL and stay running without opening a browser tab. |

The command prints `http://127.0.0.1:<port>` once ready and shuts down cleanly on `SIGINT` or `SIGTERM`.

### Export the film description (`export`)

```
node <skill>/review/review.mts export [project] [--out <file>]
```

Builds the film document from the project's TypeScript modules and writes it atomically to `<project>/review/out/film.json` (or `--out <file>`). Prints one summary line with frame count, duration, move mode, timeline row count, output path and elapsed milliseconds.

### Read and update notes (`notes`)

```
node <skill>/review/review.mts notes [project] [--all] [--json]
node <skill>/review/review.mts notes [project] --done <id> "<reply>"
node <skill>/review/review.mts notes [project] --reopen <id>
```

| Option | What it does |
|---|---|
| *(none)* | Lists open notes in plain text with camera coordinates, gaze, active timeline segments, picked spot and background. |
| `--all` | Includes `done` notes as well as `open` notes. |
| `--json` | Prints the notes (or the updated note) as JSON instead of formatted text. |
| `--done <id> ["<reply>"]` | Marks note `#<id>` as `done` and records an optional reply (pass an empty string `""` to clear a reply). |
| `--reopen <id>` | Marks note `#<id>` as `open` again. |

`--done` and `--reopen` cannot be passed together.

## Keys and controls

Keyboard shortcuts are ignored while typing in an input or text area, or when Ctrl, Alt or Meta is held.

| Key | Action |
|---|---|
| `Space` | Play or pause. When paused at the last frame with no loop, rewinds to frame 0 and plays. |
| `Left` / `Right` | Step back or forward 1 frame. |
| `Shift+Left` / `Shift+Right` | Step back or forward 1 second (`round(fps)` frames). |
| `Home` / `End` | Jump to the first or last frame. |
| `I` / `O` | Set loop start (`In`) or loop end (`Out`) at the current frame. |
| `N` | Pause playback and open the note editor at the current frame. |
| `B` | Flip between the current and previous background color. |
| `Escape` | Cancels an active timeline drag, or disarms spot picking, or closes the note editor (asking first if text was typed), or clears the loop. |

Mouse controls:

- **Timeline ruler:** click to seek; drag across two frames to set a loop range.
- **Timeline lanes:** click or drag to scrub; click a note pin to jump to that note's frame and highlight it; hover over segments, marks or the speed graph for details.
- **Timeline zoom and pan:** vertical scroll wheel zooms around the cursor; horizontal scroll wheel or the scrollbar pans; click the `1x` corner button to reset zoom.
- **Background and look controls:** pick a flat color swatch (black, white, gray, magenta) or custom color to inspect edges and holes; switch `Look` between `Draft` (meter mode: no exposure, sharpening or grain) and `Final` (with exposure, sharpening and grain). The `Sky` button is disabled while sky drawing is not supported by the project's picture code.
- **Notes panel:** click `Pin note` (or press `N`), optionally click `Click the picture to mark a spot` and click a point on the image, then save. `Copy notes for assistant` copies the same plain-text summary that `review.mts notes` prints.

## What is measured and what is not

- **Live playback vs paused frame:** During live playback, the window draws with the last finished splat sort while the next sort runs in the background, so the sort order can lag the camera by about a tenth of a second (the top-right badge reads `live`, and the transport bar shows `fps` and `sorts/s`). When playback pauses or you seek while paused, the window waits for the background sort to go idle and draws with the sort settled (`exact` on a GPU, `close` on a software renderer, or `not settled` if the sort still gave up after one retry).
- **Portals and multi-place films:** A film with portals or more than one place does not run the background sort loop; it waits for a sort pass while playing (`sortTries = 1`) and plays slower.
- **Spot picking:** Clicking the picture to mark a spot runs Spark's ray test against the active place's splat mesh. The ray can pass through a blurred or faint surface and hit something farther back. That is why the note editor displays the picked spot's distance from the lens and its height `y`, and warns when the spot sits more than 2.5 m below the lowest camera height or more than 4 times the frame's focus distance. If the film has effects, the editor also warns that a spot on moving effect splats may be off.
- **Resolution and renderer:** The default `preview` resolution (640x360 for 16:9) is for route, timing and framing only; do not judge focus or sharpness there. On a software WebGL renderer, a banner notes that colors and speed differ from a hardware render. For a `playcanvas` project, the window draws with Spark while the delivered render comes from PlayCanvas.
- **Review gates:** The review window does not replace a rendered video before a review gate (Stage 2 motion approval, Stage 3 sound approval or Stage 5 delivery).

## What changes at once and what reloads

The server watches four locations in the project (with a 200 ms debounce) and ignores `node_modules/`, `out/`, `hyperframes/` and `review/out/`:

- `src/` (recursive)
- `public/` (non-recursive; changes to `.wav`, `.mp3`, `.m4a` and `.ogg` files trigger a film rebuild)
- `tools/out/timeline.json` (triggers a film rebuild to update the stale-sound check)
- `review/notes.json` (emits a `notes` event so external updates, such as `review.mts notes --done`, show up in the window without a reload)

When a watched film file changes, the server runs `review.mts export` in a child process (60 s timeout) and rebuilds `page.js` with `esbuild` in parallel.

- **Changes at once (no page reload):** If both `engineKey` and `bundleHash` match what the page loaded with, the window fetches `/api/film` and swaps the film in place. Changes to the walk path, stops, looks, leans, camera speed, `MOVE`, flat `BACKGROUND`, `src/reviewMarks.ts` marks (when `REVIEW_ENGINE_KEY` is unchanged), `tools/out/timeline.json` and sound files update in place. The playhead stays where it was (clamped to the last frame if the film got shorter); a loop is clamped to the new length or dropped if it now starts past the end.
- **Reloads the page:** The page reloads when `engineKey` changes or when `bundleHash` changes.
  - `engineKey` is the SHA-256 of `[track.scene, track.camera, track.size, track.film ?? null, track.fx ?? null, REVIEW_ENGINE_KEY ?? null]`. Changing scan placement, camera constants, output shape, portals/places, effects or `REVIEW_ENGINE_KEY` triggers a reload.
  - `bundleHash` is the SHA-256 of the bundled `page.js`. Changing code bundled into the page (`src/phone.ts`, `src/gfx.ts`, `src/gfxItems.ts`, or modules they import) triggers a reload.
  - Before reloading, the page saves frame, loop, look mode, background, mute state, timeline zoom/offset and playing state in `sessionStorage` and restores them after load. If the film was playing, it comes back paused with a `reloaded: press play` notice.
- **Errors during editing:** If a file is saved half-written or has a syntax or runtime error, the server sends an `error` event and keeps the last good film and bundle. The window shows a one-line error banner and recovers automatically on the next clean save without restarting the server.

## Out-of-date flags

`film.stale` carries three optional warning strings, shown in the strip under the picture when non-null:

| Flag | When it is set |
|---|---|
| `stale.focus` | `FOCUS_SOURCE` in `src/motion.ts` does not start with `"center autofocus"` (or is missing, in which case it reads `"unknown (the motion model does not say)"`). |
| `stale.exposure` | `src/generated/exposure.json` contains a non-empty `ev` array whose length does not match `DURATION_IN_FRAMES`. |
| `stale.sound` | `tools/out/timeline.json` exists, and its `durationS`, step count or any step timestamp differs from the current walk (or the file cannot be read). |

The same strip also shows `640x360: do not judge focus or sharpness here` in `preview` mode, and `Drawn with Spark here; the delivered picture comes from PlayCanvas` for PlayCanvas projects.

## The notes file (`review/notes.json`)

Notes live in `<project>/review/notes.json`. Every write acquires `<project>/review/notes.lock` (waiting up to 2 s; a lock older than 10 s or owned by a dead PID is cleared as stale) and writes to a temporary file before renaming it into place, so the browser window and `review.mts notes` can write concurrently without losing updates.

Top-level object:

```json
{
  "format": "splat-walkthrough-notes",
  "version": 1,
  "nextId": 2,
  "notes": []
}
```

Each item in `notes`:

| Field | Type | Meaning |
|---|---|---|
| `id` | `number` | Monotonic positive integer ID (never reused after deletion). |
| `t` | `number` | Film time in seconds (`frame / fps`). |
| `frame` | `number` | Zero-based frame index. |
| `text` | `string` | Note text (at most 4000 characters). |
| `status` | `"open" \| "done"` | Current status. |
| `where` | `{ u, v, y, place, world }` | Lens position in room coordinates (`u`, `v`), height `y`, place index `place` and world `[x, y, z]`. |
| `looking` | `{ yawDeg, pitchDeg, target }` | Camera yaw and pitch in degrees, plus active look target name or `null`. |
| `active` | `{ walk, effects, graphics, speed }` | Active walk segment label (or `null`), active effect names, active graphic names and camera speed in m/s at that moment. |
| `point` | `{ u, v, y, world, dist? } \| null` | Optional 3D spot picked on the picture, in room coordinates, height `y`, world `[x, y, z]` and distance from the lens in meters (`dist`). |
| `background` | `Background \| null` | Optional background value (`{ color: [r, g, b] }` or `{ sky: { top, low } }`), or `null`. |
| `thumb` | `string \| null` | Relative path `"review/thumbs/<id>.jpg"` if a JPEG thumbnail was saved, else `null`. |
| `made` | `string` | ISO-8601 creation timestamp. |
| `reply` | `string \| null` | Assistant reply set via `--done` or `PATCH`, or `null`. |

If the film gets shorter so a note now has `t > durationS` or `frame >= frames`, the note is kept and labeled `(past the end of the film)` in both the CLI and the window.

## The film file (`review/out/film.json`)

Written by `review.mts export` (and refreshed by `serve`). Its TypeScript definition lives in `review/src/film-types.ts`.

### Conventions

- Right-handed world frame, `+Y` up, meters, lowest floor at `y = 0`.
- Camera looks down its local `-Z`; quaternions are `[x, y, z, w]`.
- `pos` and `quat` on each track frame give the stabilized camera at mid-readout; `qTab` holds 16 raw orientations relative to `quat` over `[qTab.t0, qTab.t1]` seconds from the frame's start.
- Room frame: `world (x, z) = C + u * A + v * N`.
- Times are seconds on the film's clock; `frame = round(t * fps)`.
- Colors in `Vec3` (`[r, g, b]`) are floats in `[0, 1]`.

### Fields

| Field | Type | Meaning |
|---|---|---|
| `format` | `"splat-walkthrough-film"` | File format tag. |
| `version` | `1` | Schema version. |
| `conventions` | `string` | Human-readable summary of the coordinate, quaternion, room and time conventions above. |
| `project` | `{ name: string, engine: "remotion" \| "hyperframes" \| "playcanvas" \| "unknown" }` | Project name (from `package.json`, falling back to folder name) and detected engine. |
| `track` | `Track` | Exact camera track structure written by `scripts/export-track.mts` (`fps`, `frameCount`, `shape`, `size`, `lensFov`, `lensMode`, `checksum`, `focusSource`, `camera`, `qTab`, `scene`, optional `film` and `fx`, and per-frame `frames`). |
| `move` | `"walk" \| "glide"` | Movement style from `MOVE` in `src/motion.ts` (defaults to `"walk"` for older projects). |
| `background` | `{ color: Vec3 } \| { sky: { top: Vec3, low: Vec3 } } \| null` | Default background from `BACKGROUND` in `src/blocking.ts`, or `null`. |
| `supports` | `{ background: boolean }` | `true` when the project's `src/phone.ts` and `src/blocking.ts` support saved backgrounds and sky. |
| `room` | `{ C: [number, number], A: [number, number], N: [number, number] }` | Room basis from `src/scene.json` (`[x, z]` pairs). |
| `perFrame` | `{ speed, u, v, yawDeg, pitchDeg, place }[]` | Per-frame body position `(u, v)`, speed (m/s), look angles (degrees) and place index. |
| `route` | `{ curve: "catmull-rom-centripetal", waypoints: { u, v, x, z, dwell?, speed? }[] }` | Waypoints from `PATH` in `src/blocking.ts`, in both room and world XZ coordinates. |
| `subjects` | `{ name, x, y, z, u, v }[]` | Named look targets from the motion model, in world and room coordinates. |
| `steps` | `{ t, x, y, z, foot: -1 \| 1 }[]` | Footstep events (`-1` left, `1` right). |
| `timeline` | `{ fps, frames, durationS, rows: TimelineRow[] }` | Timeline rows derived from the walk, looks, leans, effects, portals, graphics, speed, steps, voice `.srt` (`out/<name>_vo.srt`) and optional `REVIEW_MARKS`. Each row has `id`, `label` and `kind`: `"segments"` (`segments: { t0, t1, label, detail? }[]`), `"marks"` (`marks: { t, label }[]`), or `"graph"` (`values: number[]`, `unit: string`, one value per frame). |
| `stale` | `{ focus: string \| null, exposure: string \| null, sound: string \| null }` | Out-of-date flags described above. |
| `sound` | `string \| null` | First matching audio file found in `public/` (`mix.wav`, `audio.wav`, `ambience.wav`), or `null`. |
| `engineKey` | `string` | SHA-256 hex digest of engine-level inputs; a change requires reloading the page. |

Projects with custom per-moment events can optionally export `REVIEW_MARKS` (`{ t: number; label: string; row?: string }[]`) and `REVIEW_ENGINE_KEY` (any JSON-serializable value folded into `engineKey`) from `src/reviewMarks.ts`.

## Server routes (for another program, such as a Blender add-on)

The HTTP server binds `127.0.0.1` only. All responses to JSON and page routes send `Cache-Control: no-store`.

### Request checks

- **`Host` header:** Must be `127.0.0.1:<port>` or `localhost:<port>`; any other host returns `403`.
- **`Origin` header:** On `POST`, `PATCH`, `DELETE` and `GET /api/events`, if an `Origin` header is sent, it must be `http://127.0.0.1:<port>` or `http://localhost:<port>` (else `403`). Non-browser clients that omit `Origin` are allowed.
- **`Content-Type`:** On `POST` and `PATCH`, must be `application/json` (else `415`).
- **Body size limits:** `POST /api/notes` allows up to 4 MB (with base64 JPEG thumbnails up to 2 MB); `PATCH /api/notes/<id>` allows up to 64 KB (else `413`).
- **Public file names:** `/scan/<file>` and `/media/<file>` accept only a single filename inside `<project>/public/` matching `^[\w .-]+$` (no slashes, no `.` or `..`, else `404`).

### Endpoints

| Method and path | Purpose |
|---|---|
| `GET` / `HEAD /` | Review window HTML page. |
| `GET` / `HEAD /page.js` | Bundled client JavaScript (`500` JSON error if the bundle failed to build). |
| `GET` / `HEAD /page.css` | Stylesheet. |
| `GET /api/film` | Current `FilmDoc` JSON (`500` JSON error if the film failed to build). |
| `GET /api/state` | `{ engineKey, bundleHash, error }` describing the current server state. |
| `GET /api/events` | Server-Sent Events stream (`text/event-stream`, 20 s keepalive comments). Data lines are JSON objects: `{ "type": "film", "engineKey", "bundleHash", "ms" }`, `{ "type": "error", "message" }`, or `{ "type": "notes" }`. |
| `GET` / `HEAD /scan/<file>` | Streams `<project>/public/<file>` without Range support. |
| `GET` / `HEAD /media/<file>` | Streams `<project>/public/<file>` with HTTP `Range` support (`206` / `416`) for audio scrubbing. |
| `GET /api/notes` | Returns `{ notes: Note[] }`. |
| `POST /api/notes` | Creates a note from `{ note: NewNote, thumb?: string }` (`thumb` is optional base64 JPEG). Returns `201` with the created `Note`, or `400` on validation failure. |
| `PATCH /api/notes/<id>` | Updates any subset of `{ text, status, reply }` on note `<id>`. Returns `200` with the updated `Note`, `400` on invalid fields, or `404` if missing. |
| `DELETE /api/notes/<id>` | Deletes note `<id>` and its thumbnail file if present. Returns `204`, or `404` if missing. |
| `GET` / `HEAD /thumbs/<id>.jpg` | Streams `<project>/review/thumbs/<id>.jpg` (`image/jpeg`). |

## What it writes into a project

Everything the review window writes lives inside `<project>/review/`:

- `review/out/film.json`: exported film document.
- `review/notes.json`: saved review notes.
- `review/notes.lock`: temporary lock file created while updating `notes.json` and removed when the write finishes.
- `review/thumbs/<id>.jpg`: JPEG thumbnail saved with each note (320 px wide).

It does not modify `src/`, `public/`, `out/` or the scan file.
