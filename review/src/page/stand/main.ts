/**
 * The viewer page of a pack (review.mts pack): one film, a fixed set of looks, no editing. Everything it reads is a
 * file beside it, so it works from any folder of any plain web server. Text from the files goes in as text only.
 */
import { createPlayer } from "../player.ts";
import { windowSizePx, type WindowSize } from "../previewShape.ts";
import { createView } from "../view.ts";
import {
  addressOf, DEVICE_LOST, failureText, filmOf, loadText, lookButtons, lookSwitcher, nextLook, NO_WEBGPU, parseAddress, readPack, readStandFilm,
} from "./standState.ts";

const el = (id: string) => document.getElementById(id)!;
const message = el("message"), cover = el("cover"), load = el("load") as HTMLButtonElement, notice = el("notice");
const play = el("play"), scrub = el("scrub") as HTMLInputElement, sizeMenu = el("size") as HTMLSelectElement;
const SIZE_KEY = "stand.size";

async function json(file: string): Promise<unknown> {
  const response = await fetch(file);
  if (!response.ok) throw Error(`${file} HTTP ${response.status}`);
  return response.json();
}
function cannotDraw(error: unknown) {
  console.error("[viewer]", error);
  load.hidden = true;
  cover.hidden = false;
  message.textContent = failureText(error);
}
function savedSize(): WindowSize {
  try { return localStorage.getItem(SIZE_KEY) === "1080p" ? "1080p" : "720p"; } catch { return "720p"; }
}

/** Tell the person when the graphics device goes away. The view keeps its device to itself, so ask its canvas. */
function watchDevice(canvas: HTMLCanvasElement, lost: () => void) {
  canvas.addEventListener("webglcontextlost", lost);
  type Context = { getConfiguration?(): { device?: { lost: Promise<{ reason: string }> } } | null };
  const context = canvas.getContext("webgpu" as "2d") as unknown as Context | null;
  void context?.getConfiguration?.()?.device?.lost.then(({ reason }) => { if (reason !== "destroyed") lost(); });
}

async function open() {
  const [pack, stand] = await Promise.all([json("pack.json").then(readPack), json("film.json").then(readStandFilm)]);
  const film = filmOf(stand), { fps, frames } = film.track, shape = film.track.shape ?? "16:9";
  document.title = el("title").textContent = pack.title;
  el("credit").textContent = `Scan: ${pack.credit}. License: ${pack.license}.`;
  const ratio = windowSizePx(shape, "720p");
  el("picture").style.setProperty("--ratio", `${ratio[0]} / ${ratio[1]}`);
  message.textContent = loadText(pack);
  load.hidden = false;
  await new Promise<void>(done => load.addEventListener("click", () => done(), { once: true }));
  load.hidden = true;

  const started = performance.now();
  const wait = () => { message.textContent = `Loading the scan. ${Math.round((performance.now() - started) / 1000)} s`; };
  wait();
  const timer = setInterval(wait, 1000);
  const player = createPlayer({ fps, frames: frames.length, now: () => performance.now() });
  const initial = parseAddress(location.search, film);
  player.seek(initial.frame);
  let size = sizeMenu.value = savedSize();
  const scan = "scan/" + pack.scan.file;
  const view = await (async () => {
    const found = await fetch(scan, { method: "HEAD" });
    if (!found.ok) throw Error(`scan file HTTP ${found.status}`);
    const count = Math.min(16, Math.max(1, (navigator.hardwareConcurrency || 4) - 2));
    return createView(el("scan"), film, windowSizePx(shape, size as WindowSize), () => player.state().playing, {
      scanFile: pack.scan.file, ...(/\.ply$/.test(scan) && { scanWorkers: { url: "scan-worker.js", count } }),
    });
  })().finally(() => clearInterval(timer));
  if (!view.swapFx) throw Error("this engine cannot change looks in place");

  let dead = false, loop = 0;
  const say = (text: string) => { notice.textContent = text; };
  function stop(error: unknown) {
    if (dead) return;
    console.error("[viewer]", error);
    pause();
    say(failureText(error));
  }
  function controls() {
    const { frame, playing } = player.state();
    scrub.value = String(frame);
    el("clock").textContent = (frame / fps).toFixed(1) + " s";
    play.textContent = playing ? "Pause" : "Play";
    if (!playing && !dead) history.replaceState(null, "", addressOf(looks.id, frame, fps));
  }
  async function paint() {
    if (dead) return;
    const { frame, playing } = player.state();
    if (playing) await view.drawLiveTick!(frame, "final");
    else await view.drawExact(frame, "final");
  }
  function pause() {
    cancelAnimationFrame(loop);
    player.pause();
    controls();
  }
  function seek(frame: number) {
    pause();
    player.seek(frame);
    controls();
    paint().catch(stop);
  }
  function animate() {
    const before = player.state().frame;
    if (player.tick() !== before) paint().catch(stop);
    controls();
    if (player.state().playing) loop = requestAnimationFrame(animate);
    else paint().catch(stop);
  }
  function toggle() {
    if (dead) return;
    if (player.state().playing) return seek(player.state().frame);
    if (player.state().frame === frames.length - 1) player.seek(0);
    player.play();
    animate();
  }

  const looks = lookSwitcher(film, { swapFx: view.swapFx, setBackground: view.setBackground }, async () => { marks(); await paint(); }, () => location.reload());
  const buttons = lookButtons(film).map(({ id, name, note }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.onclick = () => choose(id);
    return { id, note, button };
  });
  el("looks").replaceChildren(...buttons.map(b => b.button));
  function marks() {
    for (const { id, note, button } of buttons) {
      button.ariaPressed = String(id === looks.id);
      if (id === looks.id) el("note").textContent = note;
    }
    controls();
  }
  let wanted: string | null = null;
  function choose(id: string | null) {
    if (dead) return;
    wanted = id;
    say(view.backend === "webgl2" ? NO_WEBGPU : "");
    looks.show(id).catch(error => {
      wanted = looks.id;
      console.error("[viewer]", error);
      say("This look could not be drawn, so you see the scan as it is.");
    });
  }

  scrub.max = String(frames.length - 1);
  scrub.oninput = () => seek(Number(scrub.value));
  play.onclick = toggle;
  sizeMenu.onchange = () => void looks.run(async () => {
    const next = sizeMenu.value as WindowSize;
    if (dead || next === size || !view.resize) return;
    try {
      await view.resize(windowSizePx(shape, next), looks.film);
      size = next;
      try { localStorage.setItem(SIZE_KEY, size); } catch { /* The size still applies to this visit. */ }
      await paint();
    } catch (error) {
      sizeMenu.value = size;
      stop(error);
    }
  });
  sizeMenu.disabled = !view.resize;
  addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLSelectElement) return;
    const onButton = event.target instanceof HTMLButtonElement;
    const frame = player.state().frame, step = event.shiftKey ? Math.round(fps) : 1;
    if (event.key === " " && !onButton) { if (!event.repeat) toggle(); }
    else if (event.key === "ArrowLeft") seek(frame - step);
    else if (event.key === "ArrowRight") seek(frame + step);
    else if (event.key.toLowerCase() === "l" && !event.repeat) choose(nextLook(film, wanted));
    else return;
    event.preventDefault();
  });
  watchDevice(view.canvas, () => {
    if (dead) return;
    pause();
    dead = true;
    say(DEVICE_LOST);
  });
  addEventListener("pagehide", () => { dead = true; cancelAnimationFrame(loop); void view.dispose(); }, { once: true });
  // Back can bring this page as it was left, with its view gone.
  addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

  await paint();
  marks();
  cover.hidden = true;
  el("controls").hidden = false;
  say(view.backend === "webgl2" ? NO_WEBGPU : view.softwareGpu ? "This computer draws without a graphics card, so playing is slow." : "");
  if (initial.look !== null) choose(initial.look);
}

open().catch(cannotDraw);
