// Plain strings only: the recipes also run where there is no scene (see signSize.ts).
const GLYPHS = /^[A-Za-z0-9 \-.,:'!?/&+*·]$/;

/** What is wrong with a ticker message, or undefined: characters the 5x7 font lacks, and marks that are not "{X}" or "{#rrggbb}". */
export const tickerMessageProblem = (message: string): string | undefined => {
  if (!message.trim()) return "the message is empty";
  for (let i = 0; i < message.length; i++) {
    const ch = message[i];
    if (ch === "{") {
      if (message[i + 1] === "#") {
        if (!/^\{#[0-9a-f]{6}\}/i.test(message.slice(i, i + 9))) return `"${message.slice(i, i + 9)}" is not a {#rrggbb} color mark`;
        i += 8;
      } else if (message[i + 2] === "}" && GLYPHS.test(message[i + 1] ?? "")) i += 2;
      else return `"${message.slice(i, i + 3)}" is not a {X} bullet or a {#rrggbb} color mark`;
    } else if (!GLYPHS.test(ch)) return `the display has no glyph for "${ch}" (it has A-Z, 0-9 and - . , : ' ! ? / & +)`;
  }
  return undefined;
};

/** Height of a ticker design's housing top above the middle of its LEDs, where its rods start (the one place this is decided). */
export const tickerTopAbove = (design: string | undefined, rows: number, pitch: number) =>
  rows * pitch / 2 + (design === "fullColor" ? 0.09 : design === "newsCrawl" ? 0.05 : 0.07); // rim, and the board's lugs
