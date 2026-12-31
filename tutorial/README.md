# The tutorial: one street, four levels

You change a real film of Queensboro Plaza in New York and see each change at once. The levels are clouds, repaint, snow
and night. You can do them with an AI agent or by hand.

## What you need

- **One install: Node**, 22.18 or newer in the 22 line, or 24 or newer: <https://nodejs.org>. The start command then
  downloads about 120 MB of packages, once.
- **This repository.** Its ZIP file will do. You do not need Git.
- **The scan.** It is a separate 2.7 GB download (below).
- **A graphics card that can hold the scan.** It has 10.9 million splats. Close other tabs and games first.

You do not need Python, ffmpeg or a video engine until you want to render a video. No page here calls an AI. If you use an
agent, it is your own.

## Get the scan

Open <https://superspl.at/scene/80ff76f5>, press **Download** and choose **Source file**, the original `.ply`. Its license
is CC BY-NC: credit the author, no commercial use. A film you make from it follows the same terms.

## Start

Open a terminal in this repository's folder. Replace the text in quotes with the path to your scan. Keep the quotes.

```sh
node tutorial/start.mjs --scan "path to your scan.ply"
```

It makes a folder `queensboro-tutorial` beside the scan and opens the film in your browser. The scan is linked, so it is
not copied. The window keeps a decoded copy of about 1 GB in that folder, so the next start is faster. Run the same command next time to go on where you stopped. To put the folder somewhere else on the same
drive, add `--folder <where>`.

**With your agent.** Open this repository's folder in your agent (the Claude desktop app can do this) and paste:

```
Start the tutorial in tutorial/README.md. My scan is at <the downloaded .ply>. Tell me what the window shows, then wait.
```

## First steps

1. **Play.** Press Space. The walker crosses the street under the elevated line. Drag along the timeline to move in time.
2. **Change the sky.** The scan has no sky, so the film draws one. Open `src/blocking.ts` in the `queensboro-tutorial`
   folder, put this line in place of the `BACKGROUND` line, and save. The window changes without loading again:

```ts
export const BACKGROUND: Background | null = { sky: { top: [0.95, 0.45, 0.25], low: [1.0, 0.8, 0.55] } };
```

3. **Undo.** Press **Undo** in the window. It takes back changes made in the file too, one at a time.

If the window shows an error, a comma or bracket is usually missing. Press **Undo**, or fix the line and save.

## The levels

| Level | Name | What it teaches |
|---|---|---|
| 1 | clouds | describing a mood, near and far |
| 2 | repaint | naming a thing, checking what was selected, and changing its color |
| 3 | snow | timing an effect to the walk, one number at a time |
| 4 | night | changing the light, and choosing what stays lit |

Not every level is open yet. This shows which ones your copy can do:

```sh
node tutorial/start.mjs --list
```

Start with [Level 3, snow](3-snow.md). Then try [Level 4, night](4-night.md) to light the green street sign.
Both use the same film. When you reopen the window, add `--level night` to print the path to that lesson.
Your edits stay in place. You make each change yourself or with your agent.

```sh
node tutorial/start.mjs --scan "path to your scan.ply" --level night
```

## Compare with daylight

After saving a look, restore the film's original `EFFECTS` and `BACKGROUND` lines from
[the starter film](film/blocking.ts). Keep the terminal running. In the review tab, keep the address through the
port number and replace the rest with the `/compare` path at the end of the lesson.

Drag the divider to see both versions at the same moment. Press Space to play. Use Back to return to the editor.
You can also [open Compare from a terminal](../review/README.md#compare-two-looks).

## Make a video

Install the rest with [Windows](../INSTALL-windows.md) or [Mac](../INSTALL-mac.md) steps. The tutorial's folder is an ordinary
project, so your agent can go on from it: ask it to render the film as it is now.

Your own scan next? See [Quick start](../README.md#quick-start-let-your-ai-assistant-do-it).
