const UNIT_SECONDS = { h: 3600, m: 60, s: 1 } as const;

const NUMBER = String.raw`(?:\d+\s+\d/\d|\d+/\d|\d+(?:\.\d+)?\s*[½¼¾]?|[½¼¾]|an?(?=\s+(?:hour|minute)))`;
/** "20 minutes", "3-4 min", "25 to 30 minutes", "an hour". */
const AMOUNT = new RegExp(
  String.raw`(?<![\w/])(?:${NUMBER}\s*(?:-|–|—|to|or)\s*)?(${NUMBER})[\s-]*(hours?|hrs?|minutes?|mins?|seconds?|secs?)(?![a-z])`,
  "giu",
);
const FRACTIONS: Readonly<Record<string, number>> = { "½": 0.5, "¼": 0.25, "¾": 0.75 };

function toNumber(text: string): number {
  if (/^an?$/i.test(text)) return 1;
  return text
    .split(/\s+|(?=[½¼¾])/)
    .filter((part) => part !== "")
    .reduce((sum, part) => {
      const [top, bottom] = part.split("/");
      const value = FRACTIONS[part] ?? Number(top) / Number(bottom ?? 1);
      return sum + (Number.isFinite(value) ? value : 0);
    }, 0);
}

/**
 * How long a step says it takes, in seconds: the longer end of a range, and amounts written
 * together ("1 hour 30 minutes") added up. `undefined` when it gives no amount of time.
 *
 * Read from the words rather than asked of the model, which mistakes temperatures for times.
 */
export function parseDurationSeconds(text: string): number | undefined {
  let total = 0;
  let end: number | undefined;
  for (const match of text.matchAll(AMOUNT)) {
    // A later, separate time ("then 5 minutes more") is left for the person to add
    if (end !== undefined && !/^[\s,]*(?:and\s+)?$/i.test(text.slice(end, match.index))) break;
    const [whole, amount = "", unit = ""] = match;
    const first = unit.charAt(0).toLowerCase();
    total += toNumber(amount) * UNIT_SECONDS[first === "h" || first === "m" ? first : "s"];
    end = match.index + whole.length;
  }
  return total > 0 ? Math.round(total) : undefined;
}
