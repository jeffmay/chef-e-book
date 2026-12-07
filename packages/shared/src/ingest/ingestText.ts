const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  deg: "°",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  ndash: "–",
  mdash: "—",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

function fromCodePoint(code: number, original: string): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return original;
  try {
    return String.fromCodePoint(code);
  } catch {
    return original;
  }
}

/**
 * Replaces HTML entities (`&#39;`, `&#x27;`, `&amp;`, `&nbsp;` …) with the characters they stand
 * for. Scraped pages hand text over with these still in it. An entity it does not know is left
 * exactly as it was, and only one pass is made, so `&amp;lt;` becomes `&lt;`, not `<`.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (entity, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      return fromCodePoint(Number.parseInt(body.slice(2), 16), entity);
    }
    if (body.startsWith("#")) return fromCodePoint(Number.parseInt(body.slice(1), 10), entity);
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
  });
}

const ISO_DURATION =
  /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

/**
 * The seconds in an ISO-8601 duration such as `PT45M`, `PT1H30M` or `P1DT2H`, or `undefined` if
 * the text is not one (years, months and weeks are not supported: a month has no fixed length).
 */
export function parseIsoDurationSeconds(text: string): number | undefined {
  const match = ISO_DURATION.exec(text.trim());
  if (match === null || text.trim() === "P" || text.trim().endsWith("T")) return undefined;
  const [, days, hours, minutes, seconds] = match;
  const total =
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3_600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0);
  return Number.isFinite(total) ? Math.round(total) : undefined;
}

/** A comma-separated list as trimmed, non-empty items: `"A, B,,"` is `["A", "B"]`. */
export function splitList(text: string | undefined): string[] {
  return (text ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}
