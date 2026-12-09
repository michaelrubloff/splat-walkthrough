const kind = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const isObject = (v: unknown): v is Record<string, unknown> => kind(v) === "object";

/**
 * Compare an answer with its sample from test/contract/v1.json and list every difference (empty when they match).
 *
 * - Objects must have the same keys; scalars must have the same type (the sample's value is only an example).
 * - Arrays are checked element by element against the sample's first element; an empty sample array accepts any elements.
 * - `null` in a sample matches only null.
 * - `{"$nullable": <sample>}` matches null or <sample>.
 * - `{"$any": <description>}` matches any value (free-form data).
 * - An object sample may carry `"$optional": ["key", ...]`: those keys may be absent, and are checked when present.
 */
export function checkShape(sample: unknown, actual: unknown, at = "$"): string[] {
  if (isObject(sample) && Object.keys(sample).length === 1 && "$any" in sample) return [];
  if (isObject(sample) && Object.keys(sample).length === 1 && "$nullable" in sample) {
    return actual === null ? [] : checkShape(sample.$nullable, actual, at);
  }
  const want = kind(sample);
  const got = kind(actual);
  if (want !== got) return [`${at}: expected ${want}, got ${got}`];
  if (want === "array") {
    const model = (sample as unknown[])[0];
    if (model === undefined) return [];
    return (actual as unknown[]).flatMap((item, i) => checkShape(model, item, `${at}[${i}]`));
  }
  if (want !== "object") return [];
  const { $optional, ...s } = sample as Record<string, unknown>;
  const optional = new Set(Array.isArray($optional) ? ($optional as string[]) : []);
  const a = actual as Record<string, unknown>;
  const out: string[] = [];
  for (const key of Object.keys(s)) {
    if (!(key in a)) {
      if (!optional.has(key)) out.push(`${at}.${key}: missing`);
    } else out.push(...checkShape(s[key], a[key], `${at}.${key}`));
  }
  for (const key of Object.keys(a)) if (!(key in s)) out.push(`${at}.${key}: not in the sample`);
  return out;
}
