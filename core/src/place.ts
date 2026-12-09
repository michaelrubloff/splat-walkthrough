export type PlaceSheet = {
  name: string;
  location?: string;
  era?: string;
  setting?: string;
  materials?: string[];
  mood?: string;
  measured: {
    palette: string[];
    brightness: number;
    kelvin: number;
    keyLight: [number, number, number] | null;
    /**
     * The scan's whites (tools/placesheet.py): the brightest unclipped flat, low-saturation patch of at least
     * 0.25 m2 that does not face down; `rgb` its median color, `level` that color's luminance, and its center and
     * normal in the world. null: no such patch. Absent: an older sheet. An older white has no `rgb`.
     */
    white?: {
      level: number; at: [number, number, number]; normal: [number, number, number]; rgb?: [number, number, number];
    } | null;
    /** Local whites spread over the scan (no two within 3 m), to calibrate each piece near it. Absent: older sheet. */
    whites?: LocalWhite[];
  } | null;
};

export type LocalWhite = {
  rgb: [number, number, number]; level: number; at: [number, number, number]; normal: [number, number, number];
  area: number; clipped: boolean;
};

export const NEUTRAL_LIGHT = { brightness: 0.5, kelvin: 5600, keyLight: null };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && [...value].every(v => typeof v === "string");
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const direction = (value: unknown): value is [number, number, number] =>
  Array.isArray(value) && value.length === 3 && finite(value[0]) && finite(value[1]) && finite(value[2]);

function invalid(field: string): never {
  throw new Error(`src/place.json: invalid ${field}`);
}

export function readPlace(raw: unknown): PlaceSheet {
  if (!isRecord(raw)) invalid("place sheet");
  if (typeof raw.name !== "string") invalid("name");
  const place: PlaceSheet = { name: raw.name, measured: null };
  for (const field of ["location", "era", "setting", "mood"] as const) {
    const value = raw[field];
    if (value === undefined) continue;
    if (typeof value !== "string") invalid(field);
    place[field] = value;
  }
  if (raw.materials !== undefined) {
    if (!strings(raw.materials)) invalid("materials");
    place.materials = raw.materials;
  }
  if (raw.measured === null) return place;
  if (!isRecord(raw.measured)) invalid("measured");
  const { palette, brightness, kelvin, keyLight, white } = raw.measured;
  if (!strings(palette)) invalid("measured.palette");
  if (!finite(brightness)) invalid("measured.brightness");
  if (!finite(kelvin)) invalid("measured.kelvin");
  if (keyLight !== null && !direction(keyLight)) invalid("measured.keyLight");
  place.measured = { palette, brightness, kelvin, keyLight };
  const { whites } = raw.measured;
  if (whites !== undefined) {
    if (!Array.isArray(whites)) invalid("measured.whites");
    place.measured.whites = whites.map(w => {
      if (!isRecord(w) || !direction(w.rgb) || !finite(w.level) || !direction(w.at) || !direction(w.normal)
        || !finite(w.area) || typeof w.clipped !== "boolean") invalid("measured.whites");
      return { rgb: w.rgb, level: w.level, at: w.at, normal: w.normal, area: w.area, clipped: w.clipped };
    });
  }
  if (white === null) place.measured.white = null;
  else if (white !== undefined) {
    if (!isRecord(white) || !finite(white.level) || !direction(white.at) || !direction(white.normal)) {
      invalid("measured.white");
    }
    if (white.rgb !== undefined && !direction(white.rgb)) invalid("measured.white");
    place.measured.white = { level: white.level, at: white.at, normal: white.normal,
      ...(white.rgb === undefined ? {} : { rgb: white.rgb }) };
  }
  return place;
}
