import type { AnyCompanion } from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";

/**
 * Checks every row against `companion`. A row that does not match means the schema and the code
 * disagree, which no request can fix, so it throws.
 */
export function readRows<C extends AnyCompanion>(
  companion: C,
  rows: readonly unknown[],
): C["type"]["infer"][] {
  return rows.map((row) => {
    const value = validate(companion, row, { dataFrom: "the admin database" });
    if (isInvalid(value)) throw value;
    return value;
  });
}

/** The single row a query returned, checked; `undefined` when there was none. */
export function readRow<C extends AnyCompanion>(
  companion: C,
  rows: readonly unknown[],
): C["type"]["infer"] | undefined {
  if (rows.length > 1)
    throw new Error(`Expected at most one ${companion.name}, got ${rows.length}`);
  return readRows(companion, rows)[0];
}
