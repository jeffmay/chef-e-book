/**
 * A `LIKE` pattern that matches text containing `text`, lower-cased (compare with `lower(...)`),
 * with `%`, `_` and `\` in it matched as themselves.
 */
export function containsPattern(text: string): string {
  return `%${text
    .trim()
    .toLowerCase()
    .replace(/[\\%_]/g, "\\$&")}%`;
}
