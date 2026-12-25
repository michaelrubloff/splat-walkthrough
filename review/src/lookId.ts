/** A look's id as it appears in a file name, a request or an answer. "none" stands for the film without its look. */
export const isLookId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
