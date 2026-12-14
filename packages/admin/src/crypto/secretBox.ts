import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Base64Url, Companion, fromBase64Url, toBase64Url } from "@recipe-book/shared";
import { type } from "arktype";

/**
 * Where the box's key is kept: the sync server's `server_keys` document store (structurally a
 * `DocumentStore`), never the database, so a copy of the database alone cannot open the box.
 */
export interface KeyStore {
  load(key: string): Promise<Uint8Array | null>;
  /** Saves only when nothing is stored under the key; `false` when another writer was first. */
  saveIfAbsent(key: string, data: Uint8Array): Promise<boolean>;
}

const STORE_KEY = "admin-secret-box-key";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = "v1";

const StoredKey = Companion(
  "StoredSecretBoxKey",
  type({
    key: Base64Url.type.narrow(
      (s, ctx) => fromBase64Url(s).length === KEY_BYTES || ctx.mustBe(`a ${KEY_BYTES}-byte key`),
    ),
  }),
);

/** Seals small secrets (TOTP secrets) with AES-256-GCM, so they are useless without the key. */
export class SecretBox {
  readonly #key: Uint8Array;

  constructor(key: Uint8Array) {
    if (key.length !== KEY_BYTES) throw new Error(`A secret box key is ${KEY_BYTES} bytes`);
    this.#key = key;
  }

  /** A box with a fresh key that is never stored (tests). */
  static generate(): SecretBox {
    return new SecretBox(randomBytes(KEY_BYTES));
  }

  seal(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    const body = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(body)}`;
  }

  /** The sealed text, or `undefined` when it was not sealed with this key or was changed. */
  open(sealed: string): string | undefined {
    const [version, ivText, bodyText, ...rest] = sealed.split(".");
    if (version !== VERSION || ivText === undefined || bodyText === undefined || rest.length > 0) {
      return undefined;
    }
    try {
      const iv = fromBase64Url(ivText);
      const body = fromBase64Url(bodyText);
      if (iv.length !== IV_BYTES || body.length < TAG_BYTES) return undefined;
      const decipher = createDecipheriv("aes-256-gcm", this.#key, iv);
      decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
      return Buffer.concat([
        decipher.update(body.subarray(0, body.length - TAG_BYTES)),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      return undefined;
    }
  }
}

/**
 * Loads the box's key, making it on a new server. Refuses to replace a key it cannot read: every
 * secret sealed with it would be lost. Instances starting together on a new server make one key
 * between them: only the first save is kept, and the others read it back.
 */
export async function loadSecretBox(store: KeyStore): Promise<SecretBox> {
  const stored = await store.load(STORE_KEY);
  if (stored !== null) return new SecretBox(readStoredKey(stored));
  const key = randomBytes(KEY_BYTES);
  const saved = await store.saveIfAbsent(
    STORE_KEY,
    new TextEncoder().encode(JSON.stringify({ key: toBase64Url(key) })),
  );
  if (saved) return new SecretBox(key);
  const winner = await store.load(STORE_KEY);
  if (winner === null) {
    throw new Error("The admin secret box key was taken by another instance, then deleted");
  }
  return new SecretBox(readStoredKey(winner));
}

function readStoredKey(bytes: Uint8Array): Uint8Array {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw new Error("The stored admin secret box key is invalid: not UTF-8 JSON", { cause: error });
  }
  const parsed = StoredKey.type(json);
  if (parsed instanceof type.errors) {
    throw new Error(`The stored admin secret box key is invalid: ${parsed.summary}`);
  }
  return fromBase64Url(parsed.key);
}
