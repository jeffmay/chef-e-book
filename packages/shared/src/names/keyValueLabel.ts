import { labelNameKey } from "./nameKey.ts";

/** A label read as `key:value`, e.g. `cuisine:chinese`. */
export type KeyValueLabel = { key: string; value: string };

const SEPARATOR = ":";

/**
 * The name of a `key:value` label, e.g. `keyValueLabelName("Cuisine", " Chinese ")` is
 * `"cuisine:chinese"`.
 *
 * Both halves are trimmed, normalized and lowercased the way every label name is matched
 * (`labelNameKey`), so the name a parser writes and the name a person types agree. The key may not
 * contain the separator; a value may (`note:a:b` is key `note`, value `a:b`).
 */
export function keyValueLabelName(key: string, value: string): string {
  const k = labelNameKey(key);
  const v = labelNameKey(value);
  if (k === "" || v === "") throw new Error("A key:value label needs both a key and a value.");
  if (k.includes(SEPARATOR)) throw new Error(`A label key cannot contain "${SEPARATOR}": ${k}`);
  return `${k}${SEPARATOR}${v}`;
}

/**
 * Reads a label name as `key:value`, splitting on the first `:`. Returns `undefined` for a name
 * that is not one (no separator, or an empty key or value), so labels made before the convention
 * — "dairy", "baking" — are simply not key:value labels rather than an error.
 *
 * Both halves are normalized with `labelNameKey` (NFKC, lowercase, collapsed whitespace), so case
 * and spacing never distinguish two labels. Accents are **not** folded: `cuisine:café` and
 * `cuisine:cafe` are different labels, as they are for every other label name.
 */
export function parseKeyValueLabelName(name: string): KeyValueLabel | undefined {
  const normalized = labelNameKey(name);
  const at = normalized.indexOf(SEPARATOR);
  if (at <= 0) return undefined;
  const key = normalized.slice(0, at).trim();
  const value = normalized.slice(at + 1).trim();
  if (key === "" || value === "") return undefined;
  return { key, value };
}
