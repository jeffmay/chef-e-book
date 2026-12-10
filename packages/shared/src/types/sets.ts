import type { type } from "arktype";
import type { ObjectType } from "arktype/internal/variants/object.ts";

/**
 * Creates a Set from an Array.
 *
 * You can convert this to readonly with .as<ReadonlySet<t>>()
 *
 * @todo is the $ type necessary?
 *
 * @example
 * const setOfStrings = setOf("string");
 * const s = setOfStrings.parse(["a", "b", "a"]);
 * console.log(s); // Set { "a", "b" }
 */
export function setOf<t>(of: type.Any<t>): ObjectType<Set<t>>;
// The overload carries `t` through: ArkType cannot compute the output of a morph on a generic Type.
export function setOf(of: type.Any<string>): ObjectType<Set<string>> {
  return of
    .array()
    .pipe((x: string[]) => new Set(x))
    .as<Set<string>>();
}

// export function readonly<t, $ = any>(set: Type<Set<t>, $>): ObjectType<ReadonlySet<t>, $> {
//   return set.as<ReadonlySet<t>>();
// }
