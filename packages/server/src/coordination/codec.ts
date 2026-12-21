/**
 * How a value is written to, and read back from, a store that cannot hold live objects. `decode`
 * never throws: a value it cannot read (corrupt, or written by another version) is `undefined`.
 */
export type Codec<T> = {
  encode(value: T): string;
  decode(raw: string): T | undefined;
};

/** A codec for a value that is plain JSON, checked by `validate` on the way back. */
export function jsonCodec<T>(validate: (value: unknown) => T | undefined): Codec<T> {
  return {
    encode: (value) => JSON.stringify(value),
    decode(raw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return undefined;
      }
      return validate(parsed);
    },
  };
}
