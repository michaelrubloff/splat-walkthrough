const kind = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/**
 * Compare an answer with its sample from test/contract/v1.json and list every difference (empty when they match).
 * Objects must have the same keys; arrays are checked element by element against the sample's first element (an empty
 * sample array accepts any elements); scalars must have the same type. A `null` in the sample accepts any value.
 */
export function checkShape(sample: unknown, actual: unknown, at = "$"): string[] {
  if (sample === null) return [];
  const want = kind(sample);
  const got = kind(actual);
  if (want !== got) return [`${at}: expected ${want}, got ${got}`];
  if (want === "array") {
    const model = (sample as unknown[])[0];
    if (model === undefined) return [];
    return (actual as unknown[]).flatMap((item, i) => checkShape(model, item, `${at}[${i}]`));
  }
  if (want !== "object") return [];
  const s = sample as Record<string, unknown>;
  const a = actual as Record<string, unknown>;
  const out: string[] = [];
  for (const key of Object.keys(s)) {
    if (!(key in a)) out.push(`${at}.${key}: missing`);
    else out.push(...checkShape(s[key], a[key], `${at}.${key}`));
  }
  for (const key of Object.keys(a)) if (!(key in s)) out.push(`${at}.${key}: not in the sample`);
  return out;
}
