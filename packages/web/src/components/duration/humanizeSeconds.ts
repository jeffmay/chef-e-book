import humanize, { type HumanizeDurationOptions } from "humanize-duration";

const HUMANIZE_OPTS = {
  units: ["h", "m", "s"],
  largest: 2,
  round: true,
} as const satisfies HumanizeDurationOptions;

export function humanizeSeconds(seconds: number): string {
  return humanize(seconds * 1000, HUMANIZE_OPTS);
}
