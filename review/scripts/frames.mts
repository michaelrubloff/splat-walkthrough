import { crc32, deflateSync, inflateSync } from "node:zlib";

type Frame = { width: number; height: number; pixels: Uint8Array };
const signature = Buffer.from("89504e470d0a1a0a", "hex");

function chunk(type: string, bytes: Buffer) {
  const result = Buffer.alloc(bytes.length + 12);
  result.writeUInt32BE(bytes.length);
  result.write(type, 4);
  bytes.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

export function encode({ width, height, pixels }: Frame) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = 4 * width;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}

// Only the non-interlaced, 8-bit RGB(A) format emitted by canvas.toDataURL.
export function decode(png: Buffer) {
  if (!png.subarray(0, 8).equals(signature) || png.toString("ascii", 12, 16) !== "IHDR") throw Error("Expected a PNG");
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const channels = png[25] === 6 ? 4 : 3;
  if (!width || !height || width * height > 16_000_000 || png[24] !== 8 || ![2, 6].includes(png[25]) || png[28]) {
    throw Error("Unsupported canvas PNG");
  }
  const parts: Buffer[] = [];
  for (let i = 8; i < png.length;) {
    const end = i + 8 + png.readUInt32BE(i);
    if (crc32(png.subarray(i + 4, end)) !== png.readUInt32BE(end)) throw Error("PNG checksum mismatch");
    if (png.toString("ascii", i + 4, i + 8) === "IDAT") parts.push(png.subarray(i + 8, end));
    i = end + 4;
  }
  const stride = width * channels + 1;
  const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: stride * height });
  if (raw.length !== stride * height) throw Error("Truncated PNG");
  const pixels = Buffer.alloc(width * height * 4, 255);
  let dst = 0;
  for (let row = 0; row < raw.length; row += stride) {
    const filter = raw[row];
    if (filter > 4) throw Error("Unknown PNG filter");
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + channels ? raw[i - channels] : 0;
      const up = row ? raw[i - stride] : 0;
      const corner = row && i > row + channels ? raw[i - stride - channels] : 0;
      const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up :
        filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
      raw[i] += predicted;
      pixels[dst++] = raw[i];
      if (channels === 3 && dst % 4 === 3) dst++;
    }
  }
  return { width, height, pixels };
}

export function compare(a: Frame, b: Frame) {
  const { width, height } = a;
  if (width !== b.width || height !== b.height) throw Error("Frame dimensions differ");
  const pixels = Buffer.alloc(width * height * 4);
  let maxChannelDiff = 0, differingPixels = 0, squared = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    let peak = 0;
    for (let j = i; j < i + 4; j++) {
      const d = Math.abs(a.pixels[j] - b.pixels[j]);
      peak = Math.max(peak, d);
      squared += d * d;
    }
    if (peak) differingPixels++;
    maxChannelDiff = Math.max(maxChannelDiff, peak);
    pixels.fill(Math.min(255, peak * 16), i, i + 3);
    pixels[i + 3] = 255;
  }
  const share = differingPixels / (width * height);
  const psnr = squared ? 10 * Math.log10(255 ** 2 * pixels.length / squared) : "Infinity";
  return { diff: { width, height, pixels }, metrics: { width, height, equalBytes: !differingPixels,
    maxChannelDiff, differingPixels, share, psnr, pass: maxChannelDiff <= 2 && share < 0.001 } };
}

/** Preserve both originals even if a resize left one at the wrong resolution. */
export function compareCaptures(a: Frame, b: Frame) {
  const width = Math.max(a.width, b.width), height = Math.max(a.height, b.height);
  const pad = (frame: Frame) => {
    if (width === frame.width && height === frame.height) return frame;
    const pixels = Buffer.alloc(width * height * 4);
    const stride = frame.width * 4;
    for (let y = 0; y < frame.height; y++) {
      pixels.set(frame.pixels.subarray(y * stride, (y + 1) * stride), y * width * 4);
    }
    return { width, height, pixels };
  };
  const { metrics, diff } = compare(pad(a), pad(b));
  const dimensionsMatch = a.width === b.width && a.height === b.height;
  if (!dimensionsMatch) metrics.pass = metrics.equalBytes = false;
  return { metrics: { ...metrics, liveSize: [a.width, a.height], freshSize: [b.width, b.height] }, diff };
}
