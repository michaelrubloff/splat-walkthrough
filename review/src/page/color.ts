import type { Background, Vec3 } from "../film-types.ts";

const byteOf = (c: number): number => Math.min(255, Math.max(0, Math.round(c * 255)));

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

const fmtNum = (n: number): string => String(Number(n.toFixed(4)) + 0);

const fmtVec3 = (v: Vec3): string => `[${v.map(fmtNum).join(", ")}]`;

const isVec3 = (raw: unknown): raw is Vec3 =>
  Array.isArray(raw) &&
  raw.length === 3 &&
  typeof raw[0] === "number" &&
  typeof raw[1] === "number" &&
  typeof raw[2] === "number" &&
  Number.isFinite(raw[0]) &&
  Number.isFinite(raw[1]) &&
  Number.isFinite(raw[2]);

export const hexOf = (c: Vec3): number => (byteOf(c[0]) << 16) | (byteOf(c[1]) << 8) | byteOf(c[2]);

export const cssOf = (c: Vec3): string => `#${hexOf(c).toString(16).padStart(6, "0")}`;

export const vecOf = (css: string): Vec3 => {
  const trimmed = css.trim();
  const hex = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  let r: number;
  let g: number;
  let b: number;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    r = Number.parseInt(hex.slice(0, 2), 16);
    g = Number.parseInt(hex.slice(2, 4), 16);
    b = Number.parseInt(hex.slice(4, 6), 16);
  } else if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    r = Number.parseInt(hex[0] + hex[0], 16);
    g = Number.parseInt(hex[1] + hex[1], 16);
    b = Number.parseInt(hex[2] + hex[2], 16);
  } else {
    throw new Error(`invalid hex color: ${css}`);
  }
  return [round3(r / 255), round3(g / 255), round3(b / 255)];
};

export const literalOf = (bg: Background | null): string => {
  if (bg === null) return "null";
  if ("color" in bg) return `{ color: ${fmtVec3(bg.color)} }`;
  return `{ sky: { top: ${fmtVec3(bg.sky.top)}, low: ${fmtVec3(bg.sky.low)} } }`;
};

export const cloneBackground = (bg: Background | null): Background | null => {
  if (bg === null) return null;
  if ("color" in bg) {
    return { color: [bg.color[0], bg.color[1], bg.color[2]] };
  }
  return {
    sky: {
      top: [bg.sky.top[0], bg.sky.top[1], bg.sky.top[2]],
      low: [bg.sky.low[0], bg.sky.low[1], bg.sky.low[2]],
    },
  };
};

export const parseBackground = (raw: unknown): Background | null | undefined => {
  if (raw === null) return null;
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  if ("color" in obj) {
    if (!isVec3(obj.color)) return undefined;
    return { color: [obj.color[0], obj.color[1], obj.color[2]] };
  }
  if ("sky" in obj && typeof obj.sky === "object" && obj.sky !== null) {
    const sky = obj.sky as Record<string, unknown>;
    if (!isVec3(sky.top) || !isVec3(sky.low)) return undefined;
    return {
      sky: {
        top: [sky.top[0], sky.top[1], sky.top[2]],
        low: [sky.low[0], sky.low[1], sky.low[2]],
      },
    };
  }
  return undefined;
};

const flatHexOf = (bg: Background | null): number | null => {
  if (bg === null) return 0x000000;
  if ("color" in bg) return hexOf(bg.color);
  return null;
};

export const sameBackground = (a: Background | null, b: Background | null): boolean => {
  const ha = flatHexOf(a);
  const hb = flatHexOf(b);
  if (ha !== null || hb !== null) {
    return ha === hb;
  }
  return literalOf(a) === literalOf(b);
};
