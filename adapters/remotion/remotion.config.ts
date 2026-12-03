/**
 * Note: When using the Node.JS APIs, the config file
 * doesn't apply. Instead, pass options directly to the APIs.
 *
 * All configuration options: https://remotion.dev/docs/config
 */

import { Config } from "@remotion/cli/config";

Config.setRspack(true);
Config.setVideoImageFormat("jpeg");
Config.setJpegQuality(95);
Config.setOverwriteOutput(true);
Config.setDefaultPremountInSeconds(2);
// GPU WebGL in headless Chrome (needed for splat rendering)
Config.setChromiumOpenGlRenderer("angle");
// One tab by default. Every tab loads the whole scan into GPU memory (and takes ~20 s to start), so how many fit
// depends on your card and your scan. If the card has room, raise the number here (it then covers every render,
// tools/youtube4k.py included) or pass --concurrency=<n> to one `npx remotion render`. Frames are independent, so
// tabs split them freely and the output is bit-identical whatever the count. Measured at 4K on a workstation card:
// 0.58 s/frame with 1 tab, ~0.41 with 2, 0.38 with 3 (GPU-bound beyond that) ([concurrency]).
Config.setConcurrency(1);
Config.setDelayRenderTimeoutInMilliseconds(600000);
// Remotion 4's default colour space leaves frames as untagged BT.601. Render every master in true BT.709
// (this makes it the default for any render from this project; [colorspace]).
Config.setColorSpace("bt709");
