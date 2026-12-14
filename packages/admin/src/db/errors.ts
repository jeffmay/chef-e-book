import { Companion } from "@recipe-book/shared";
import { type } from "arktype";

/** Postgres's SQLSTATE for a unique violation. */
const UNIQUE_VIOLATION = "23505";

/** The fields of a Postgres error that both adapters raise (`pg` and PGlite share them). */
const PostgresError = Companion(
  "PostgresError",
  type({ code: "string", "constraint?": "string | undefined" }),
);

/**
 * Whether `error` is a unique violation of `constraint`, so a caller can turn a lost race (two
 * writers passing the same check) into the refusal the check would have given.
 */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  const parsed = PostgresError.type(error);
  return (
    !(parsed instanceof type.errors) &&
    parsed.code === UNIQUE_VIOLATION &&
    parsed.constraint === constraint
  );
}
