// Authoring names on the left, resolved clock names on the right. RGB is linear light.
const scalar = <K extends string>(key: K, min: number, max = Infinity) => ({ key, min, max, live: true } as const);
export const WEATHER_FIELDS = {
  at: scalar("t0", -Infinity),
  grow: scalar("grow", 0.05),
  clear: scalar("tClear", -Infinity),
  clearS: scalar("clearS", 0.05),
  amount: scalar("amount", 0, 2),
  reach: scalar("reach", 3, 2000),
  low: scalar("low", 0, 1),
  top: scalar("top", 0.3, 6),
  drift: scalar("drift", 0, 2),
  halo: scalar("halo", 0, 1),
  color: { key: "color", min: 0, max: 1, live: true },
} as const;

export type WeatherField = keyof typeof WEATHER_FIELDS;
export const liveWeather = Object.values(WEATHER_FIELDS).filter(field => field.live);
export function validWeatherValue(field: typeof WEATHER_FIELDS[WeatherField], value: unknown) {
  const valid = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= field.min && v <= field.max;
  return field.key === "color" ? Array.isArray(value) && value.length === 3 && Array.from(value).every(valid) : valid(value);
}
