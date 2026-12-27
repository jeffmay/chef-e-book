const UNIT_SECONDS = { h: 3600, m: 60, s: 1 } as const;

const SMALL_WORDS = [
  ...["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"],
  ...["eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen"],
  ...["eighteen", "nineteen"],
];
const TENS_WORDS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const WORD_VALUES = new Map<string, number>([
  ...SMALL_WORDS.map((word, i) => [word, i + 1] as const),
  ...TENS_WORDS.map((word, i) => [word, (i + 2) * 10] as const),
]);

// Longest first, so "fourteen" is not read as "four"
const ONES = SMALL_WORDS.slice(0, 9).join("|");
const TEENS_AND_ONES = [...SMALL_WORDS].reverse().join("|");
const WORDS = String.raw`(?:(?:${TENS_WORDS.join("|")})(?:[\s-](?:${ONES}))?|${TEENS_AND_ONES})`;
const DIGITS = String.raw`\d+\s+\d/\d|\d+/\d|\d+(?:\.\d+)?\s*[½¼¾]?|[½¼¾]`;
const BEFORE_UNIT = String.raw`(?=[\s-]+(?:hour|minute))`;
const NUMBER = String.raw`(?:(?:${DIGITS}|${WORDS})(?:\s+and\s+a\s+half)?|half(?:\s+an?)?${BEFORE_UNIT}|an?${BEFORE_UNIT})`;
/** Between the ends of a range. The hyphen inside "forty-five" is not one. */
const RANGE = String.raw`(?:(?<!ty)-|-(?!(?:${ONES})(?![a-z]))|–|—|to|or)`;
/** "20 minutes", "3-4 min", "25 to 30 minutes", "one hour", "half an hour". */
const AMOUNT = new RegExp(
  String.raw`(?<![\w/])(?:${NUMBER}\s*${RANGE}\s*)?(${NUMBER})[\s-]*(hours?|hrs?|minutes?|mins?|seconds?|secs?)(?![a-z])(\s+and\s+a\s+half(?![a-z]))?`,
  "giu",
);
const FRACTIONS: Readonly<Record<string, number>> = { "½": 0.5, "¼": 0.25, "¾": 0.75 };

function toNumber(text: string): number {
  const lower = text.toLowerCase();
  if (lower.startsWith("half")) return 0.5;
  if (lower === "a" || lower === "an") return 1;
  const whole = lower.replace(/\s+and\s+a\s+half$/, "");
  const half = whole === lower ? 0 : 0.5;
  if (/^[a-z]/.test(whole)) {
    return whole.split(/[\s-]+/).reduce((sum, word) => sum + (WORD_VALUES.get(word) ?? 0), half);
  }
  return half + digitsToNumber(whole);
}

function digitsToNumber(text: string): number {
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
    const [whole, amount = "", unit = "", andAHalf] = match;
    // "one second sheet" counts sheets
    if (/^sec(ond)?$/i.test(unit) && /^[a-z]/i.test(amount)) continue;
    const first = unit.charAt(0).toLowerCase();
    const units = toNumber(amount) + (andAHalf === undefined ? 0 : 0.5);
    total += units * UNIT_SECONDS[first === "h" || first === "m" ? first : "s"];
    end = match.index + whole.length;
  }
  return total > 0 ? Math.round(total) : undefined;
}
