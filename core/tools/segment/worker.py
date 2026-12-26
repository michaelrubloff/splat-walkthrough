"""Isolated, offline segment worker. The sole argument is a local job.json."""
from concurrent.futures import ThreadPoolExecutor
import gc
import json
import math
import os
from pathlib import Path
import sys
import threading

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from objects_lift import BLOCK, NEAR, OPACITY, bitmap, camera

WIDTH, HEIGHT = 1440, 810  # Model image dimensions.
MAX_JOB = 128*1024  # Bound camera and prompt metadata in bytes.
MAX_VIEWS = 48  # Six panoramas.
MAX_PROMPTS = 41  # 64 defaults and up to 100 additions in groups of four.
PROMPT = 4  # Maximum words per query.
WORD = 40  # Maximum characters per vocabulary entry.
PARALLEL = 4  # Concurrent CPU views.
MARGIN = (.6, .7)  # Project beyond image half-width and half-height for edge footprints.
VARIANCE = .3  # Minimum additive pixel variance.
SIGMA = 3.  # Truncate the projected Gaussian here.
RADIUS = 200  # Bound the work for near-camera splats in pixels.
TRANSMIT = .004  # Stop compositing when remaining light falls below this.
BACKGROUND = .75  # Trial's neutral gray.
SH_DC = .28209479  # Constant spherical harmonic.
BOX = .30  # Minimum detector confidence.
TEXT = .25  # Minimum text confidence.
OVERLAP = .8  # Suppress duplicate boxes above this IoU.
AREA = .6  # Reject boxes covering this fraction of the picture.
MASK_PIXELS = 60  # Ignore smaller masks.
SAM_SIDE = 1024  # SAM encoder square side in pixels.
BATCH = (8, 64)  # Low-memory and standard box batches.
LOGIT = 0.  # Binary foreground cutoff after bilinear upsampling.
TEST_IOU = .45  # Require substantial coverage and reject masks dominated by background.
TEST_DEPTH = 2.  # Distance in meters to synthetic shadow splats.
TEST_PROMPTS = [["red box", "box", "cube", "package"]]


def valid_word(text):
    return (isinstance(text, str) and 0 < len(text) <= WORD and text.strip() == text
            and all(c.isalnum() or c in " -" for c in text) and any(c.isalnum() for c in text))


def label(text, words):
    """Only known vocabulary can become a suggestion."""
    if not valid_word(text):
        return None
    if text in words:
        return text
    phrases = [word for word in words if f" {word} " in f" {text} "]
    return max(phrases, key=len, default=None)


def runs(image):
    flat = np.pad(image.ravel().astype(bool), 1)
    edges = np.flatnonzero(flat[1:] != flat[:-1])
    return np.column_stack((edges[::2], edges[1::2]-edges[::2])).astype("<i4")


def check(job):
    def require(ok):
        if not ok:
            raise ValueError("invalid segment job")

    require(isinstance(job, dict) and type(job.get("low")) is bool
            and isinstance(job.get("weights"), str) and Path(job["weights"]).is_absolute())
    if job.get("mode") == "test":
        require(set(job) == {"mode", "weights", "low"})
        return
    require(set(job) == {"mode", "weights", "low", "place", "views", "draw", "prompts"})
    require(job["mode"] == "run" and type(job["place"]) is int and job["place"] >= 0
            and job["draw"] in ("cpu", "renderer"))
    require(isinstance(job["prompts"], list) and 0 < len(job["prompts"]) <= MAX_PROMPTS)
    for prompt in job["prompts"]:
        require(isinstance(prompt, list) and 0 < len(prompt) <= PROMPT and all(map(valid_word, prompt)))
    require(isinstance(job["views"], list) and 0 < len(job["views"]) <= MAX_VIEWS)
    for v in job["views"]:
        require(isinstance(v, dict) and set(v) == {"eye", "yaw", "pitch", "hfov"}
                and isinstance(v["eye"], list) and len(v["eye"]) == 3)
        require(all(type(x) in (int, float) and math.isfinite(x)
                    for x in [*v["eye"], v["yaw"], v["pitch"], v["hfov"]]))
        require(0 < v["hfov"] < 180 and abs(v["pitch"]) <= 90 and abs(v["yaw"]) <= 360)


def load(place):
    """Read the plain PLY in blocks. Rotate each ellipsoid into the room frame."""
    import scene
    import scanin

    scene.select(place)
    path = scene.CFG["ply"]
    scanin.check_plain(path, check_payload=True)
    offset, props, n = scene.read_ply_header(path)
    source = np.memmap(path, dtype="<f4", mode="r", offset=offset, shape=(n, len(props)))
    a, normal = scene.A, scene.N
    rotation = scene.rotation()
    basis = np.array([[a[0], 0, a[1]], [normal[0], 0, normal[1]], [0, 1, 0]]) @ rotation
    scale = scene.CFG["scale"]
    points = np.empty((n, 3), "f4")
    colors = np.empty_like(points)
    cov = np.empty((n, 6), "f4")
    opacity = np.empty(n, "f4")
    end = 0
    for start in range(0, n, BLOCK):
        block = source[start:start+BLOCK]
        op = 1/(1+np.exp(-block[:, props.index("opacity")]))
        keep = op > OPACITY
        out = slice(end, end+int(keep.sum()))
        end = out.stop

        def columns(names):
            return np.column_stack([block[:, props.index(key)][keep] for key in names])

        opacity[out] = op[keep]
        x, y, z = (columns("xyz").astype(float)*scale @ rotation.T).T
        points[out] = np.column_stack([*scene.to_uv(x, z), y-scene.CFG["floor"]])
        colors[out] = (.5+SH_DC*columns(f"f_dc_{i}" for i in range(3))).clip(0, 1)
        axes = np.exp(columns(f"scale_{i}" for i in range(3))).astype(float)*scale
        q = columns(f"rot_{i}" for i in range(4)).astype(float)
        norm = np.linalg.norm(q, axis=1)
        q[norm == 0, 0] = 1.
        w, x, y, z = (q/np.where(norm == 0, 1., norm)[:, None]).T
        orient = np.column_stack([
            1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y),
            2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x),
            2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y),
        ]).reshape(-1, 3, 3)
        transform = (basis @ orient)*axes[:, None, :]
        matrix = transform @ transform.transpose(0, 2, 1)
        cov[out] = matrix[:, [0, 0, 0, 1, 1, 2], [0, 1, 2, 1, 2, 2]]
    return points[:end], cov[:end], colors[:end], opacity[:end]


def _draw(order, px, py, a, b, c, depth, opacity, colors):
    """Compiled with nogil. Keep the strongest *contribution*, after attenuation."""
    image = np.zeros((HEIGHT, WIDTH, 3), np.float32)
    trans = np.ones((HEIGHT, WIDTH), np.float32)
    best = np.zeros((HEIGHT, WIDTH), np.float32)
    front = np.zeros((HEIGHT, WIDTH), np.float32)
    for i in order:
        det = a[i]*c[i]-b[i]*b[i]
        if det <= 0:
            continue
        rx = min(SIGMA*np.sqrt(a[i]), RADIUS)
        ry = min(SIGMA*np.sqrt(c[i]), RADIUS)
        for y in range(max(0, int(py[i]-ry)), min(HEIGHT, int(py[i]+ry)+2)):
            for x in range(max(0, int(px[i]-rx)), min(WIDTH, int(px[i]+rx)+2)):
                t = trans[y, x]
                if t < TRANSMIT:
                    continue
                dx, dy = x+.5-px[i], y+.5-py[i]
                power = (c[i]*dx*dx - 2*b[i]*dx*dy + a[i]*dy*dy)/det
                if power > SIGMA**2:
                    continue
                weight = t*opacity[i]*np.exp(-.5*power)
                trans[y, x] = t-weight
                for channel in range(3):
                    image[y, x, channel] += weight*colors[i, channel]
                if weight > best[y, x]:
                    best[y, x] = weight
                    front[y, x] = depth[i]
    return image, trans, front


def perspective(data, view, draw):
    points, cov, colors, opacity = data
    eye, axes, focal = camera(view, WIDTH)
    right, down, forward = axes
    parts = []
    for start in range(0, len(points), BLOCK):
        x, y, z = ((points[start:start+BLOCK]-eye) @ axes.astype("f4").T).T
        i = np.flatnonzero((z > NEAR) & (abs(x)*focal < z*WIDTH*MARGIN[0])
                           & (abs(y)*focal < z*HEIGHT*MARGIN[1]))
        depth = z[i].astype(float)
        u, v = x[i]/depth, y[i]/depth
        du = (right-u[:, None]*forward)*(focal/depth)[:, None]
        dv = (down-v[:, None]*forward)*(focal/depth)[:, None]
        source = cov[start+i]

        def quadratic(p, q):
            return sum(source[:, j]*(p[:, r]*q[:, s] if r == s else p[:, r]*q[:, s]+p[:, s]*q[:, r])
                       for j, (r, s) in enumerate(((0, 0), (0, 1), (0, 2), (1, 1), (1, 2), (2, 2))))

        parts.append(((i+start).astype(np.int32), WIDTH/2+u*focal, HEIGHT/2+v*focal,
                      quadratic(du, du)+VARIANCE, quadratic(du, dv), quadratic(dv, dv)+VARIANCE, depth))
    idx, px, py, a, b, c, depth = (np.concatenate(col) for col in zip(*parts))
    del parts
    order = np.argsort(depth, kind="stable")
    ties = np.diff(depth[order]) == 0
    if ties.any():
        at = np.flatnonzero(np.r_[ties, False] | np.r_[False, ties])
        same = order[at]
        j = idx[same]
        rank = np.lexsort((*colors[j].T, opacity[j], a[same], b[same], c[same], *points[j].T, depth[same]))
        order[at] = same[rank]
    image, trans, front = draw(order, px, py, a, b, c, depth, opacity[idx], colors[idx])
    return image + trans[..., None]*BACKGROUND, front


def test_picture(folder, draw):
    """Project four dark splats for a contact shadow, then draw the three faces of a box."""
    view = dict(eye=[0, 0, 0], yaw=0, pitch=0, hfov=90)
    points = np.array([[TEST_DEPTH, v, -.56] for v in (-.4, -.15, .15, .4)], "f4")
    cov = np.tile(np.array([.001, 0, 0, .04, 0, .003], "f4"), (len(points), 1))
    data = points, cov, np.zeros_like(points), np.full(len(points), .45, "f4")
    image, front = perspective(data, view, draw)
    if not np.isclose(front[607, WIDTH//2], TEST_DEPTH):
        raise ValueError("compiled drawing returned the wrong depth")
    np.save(folder/"front-00.npy", front, allow_pickle=False)
    picture = Image.fromarray((image.clip(0, 1)*255).astype("u1"))
    expected = Image.new("1", picture.size)
    faces = [
        ([(480, 245), (630, 155), (960, 215), (820, 310)], "#ff675a"),
        ([(480, 245), (820, 310), (820, 650), (480, 578)], "#d92319"),
        ([(820, 310), (960, 215), (960, 545), (820, 650)], "#9b1514"),
    ]
    for polygon, color in faces:
        ImageDraw.Draw(picture).polygon(polygon, fill=color)
        ImageDraw.Draw(expected).polygon(polygon, fill=1)
    picture.save(folder/"view-00.png")
    return np.asarray(expected, dtype=bool)


def check_test_masks(folder, expected):
    """Read back the worker's serialized masks, including holes and raster ordering."""
    records = json.loads((folder/"masks.json").read_bytes())
    with np.load(folder/"masks.npz", allow_pickle=False) as archive:
        pairs = archive["runs"]
    for record in records:
        start, count = record["start"], record["count"]
        if not count:
            continue
        mask = bitmap(pairs[start:start+count], expected.shape)
        if (mask & expected).sum() >= TEST_IOU*(mask | expected).sum():
            return
    raise ValueError("no mask covered the synthetic red box")


def rasterize(job, folder):
    from numba import njit

    draw = njit(fastmath=True, nogil=True)(_draw)
    if job["mode"] == "test":
        print("draw 0", flush=True)
        expected = test_picture(folder, draw)
        print("done 0", flush=True)
        return expected
    data = load(job["place"])

    def one(pair):
        i, view = pair
        # Use a single write per record so the four drawing threads cannot mix lines.
        sys.stdout.write(f"draw {i}\n")
        sys.stdout.flush()
        image, front = perspective(data, view, draw)
        np.save(folder/f"front-{i:02}.npy", front, allow_pickle=False)
        if job["draw"] == "cpu":
            Image.fromarray((image.clip(0, 1)*255).astype("u1")).save(folder/f"view-{i:02}.png")
        sys.stdout.write(f"done {i}\n")
        sys.stdout.flush()

    with ThreadPoolExecutor(max_workers=PARALLEL) as pool:
        list(pool.map(one, enumerate(job["views"])))


def picture(folder, number):
    with Image.open(folder/f"view-{number:02}.png") as image:
        if image.size != (WIDTH, HEIGHT):
            raise ValueError("wrong still size")
        return image.convert("RGB")


def find(job, folder, count, prompts):
    import torch
    from torchvision.ops import nms
    from transformers import AutoProcessor, AutoModelForZeroShotObjectDetection

    path = Path(job["weights"])/"grounding-dino-base"
    processor = AutoProcessor.from_pretrained(path, local_files_only=True, trust_remote_code=False)
    model = AutoModelForZeroShotObjectDetection.from_pretrained(
        path, local_files_only=True, trust_remote_code=False, use_safetensors=True).to("cuda").eval()
    words = [word for group in prompts for word in group]
    results = []
    for i in range(count):
        print(f"detect {i}", flush=True)
        image = picture(folder, i)
        boxes, scores, names = [], [], []
        for group in prompts:
            inputs = processor(images=image, text=". ".join(group)+".", return_tensors="pt").to("cuda")
            with torch.autocast("cuda", torch.float16):
                output = model(**inputs)
            found = processor.post_process_grounded_object_detection(
                output, inputs.input_ids, threshold=BOX, text_threshold=TEXT, target_sizes=[(HEIGHT, WIDTH)])[0]
            texts = found["text_labels"] if "text_labels" in found else found["labels"]
            for box, score, text in zip(found["boxes"], found["scores"], texts):
                name = label(text, words)
                x0, y0, x1, y1 = box.tolist()
                if name and 0 < (x1-x0)*(y1-y0) < AREA*WIDTH*HEIGHT:
                    boxes.append(box.float())
                    scores.append(float(score))
                    names.append(name)
        keep = nms(torch.stack(boxes), torch.tensor(scores, device="cuda"), OVERLAP).tolist() if boxes else []
        results.append([(boxes[j].tolist(), scores[j], names[j]) for j in keep])
    return results


def outline(job, folder, detections, batch):
    import torch
    from transformers import Sam2Model, Sam2Processor

    path = Path(job["weights"])/"sam2.1-hiera-large"
    processor = Sam2Processor.from_pretrained(path, local_files_only=True)
    model = Sam2Model.from_pretrained(path, local_files_only=True, use_safetensors=True).to("cuda").eval()
    scale = torch.tensor([SAM_SIDE/WIDTH, SAM_SIDE/HEIGHT]*2, device="cuda")
    records, arrays = [], []
    offset = 0
    for i, boxes in enumerate(detections):
        print(f"outline {i}", flush=True)
        if not boxes:
            continue
        image = picture(folder, i)
        inputs = processor(images=image, return_tensors="pt").to("cuda")
        with torch.autocast("cuda", torch.bfloat16):
            embedding = model.get_image_embeddings(inputs["pixel_values"])
        for start in range(0, len(boxes), batch):
            group = boxes[start:start+batch]
            prompts = torch.tensor([b for b, _, _ in group], device="cuda")*scale
            with torch.autocast("cuda", torch.bfloat16):
                output = model(image_embeddings=embedding, input_boxes=prompts[None], multimask_output=False)
            logits = output.pred_masks[0, :, 0]
            full = torch.nn.functional.interpolate(logits[:, None].float(), (HEIGHT, WIDTH),
                                                   mode="bilinear", align_corners=False)
            for mask, (_, score, name) in zip((full[:, 0] > LOGIT).cpu().numpy(), group, strict=True):
                if mask.sum() < MASK_PIXELS:
                    continue
                pairs = runs(mask)
                records.append(dict(view=i, label=name, score=score, start=offset, count=len(pairs)))
                arrays.append(pairs)
                offset += len(pairs)
            del full, output, logits
        del embedding
    pairs = np.concatenate(arrays) if arrays else np.empty((0, 2), "<i4")
    np.savez_compressed(folder/"masks.npz", runs=pairs)
    (folder/"masks.json").write_bytes((json.dumps(records, allow_nan=False)+"\n").encode())


def infer(job, folder, batch):
    import torch

    test = job["mode"] == "test"
    if test:
        torch.ones(1, device="cuda").sum().item()
    with torch.inference_mode():
        detections = find(job, folder, 1 if test else len(job["views"]), TEST_PROMPTS if test else job["prompts"])
        if test and not any(detections):
            raise ValueError("detector did not find the synthetic red box")
        # Only ordinary Python boxes and labels survive find(). Drop cached CUDA allocations too.
        gc.collect()
        torch.cuda.empty_cache()
        outline(job, folder, detections, batch)


def offline():
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                      HF_HUB_DISABLE_IMPLICIT_TOKEN="1", DO_NOT_TRACK="1", TOKENIZERS_PARALLELISM="false")

    def deny(event, args):
        if event.startswith("socket."):
            raise PermissionError("network disabled in segment worker")

    sys.addaudithook(deny)


def watch_parent():
    # Only the controller owns the write end. EOF also works after a hard kill.
    try:
        os.read(0, 1)
    finally:
        os._exit(1)


def main(path):
    from objects_model import lock, worker_slot

    offline()
    if path.stat().st_size > MAX_JOB:
        raise ValueError("oversize job")
    job = json.loads(path.read_bytes())
    check(job)
    with lock(worker_slot(Path(job["weights"]).parent)):
        print("worker ready", flush=True)
        if os.read(0, 1) != b"1":
            sys.exit("Controller stopped before worker startup.")
        threading.Thread(target=watch_parent, daemon=True).start()
        try:
            execute(job, path.parent)
        except Exception as exc:
            if job["mode"] == "test":
                sys.exit("Self-test failed. " + " ".join(str(exc).split())[:64])
            raise


def execute(job, folder):
    expected = rasterize(job, folder)
    import torch

    batch = BATCH[not job["low"]]
    for size in (batch, batch//2):
        try:
            infer(job, folder, size)
            if job["mode"] == "test":
                print("check 0", flush=True)
                check_test_masks(folder, expected)
            return
        except torch.cuda.OutOfMemoryError:
            if size != batch:
                free, total = torch.cuda.mem_get_info()
                sys.exit(f"CUDA out of memory at batches {batch}, {size}. Free {free//2**20}/{total//2**20} MiB")
        gc.collect()
        torch.cuda.empty_cache()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
