/// <reference types="node" />

import { createHmac } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The server `ServerAdmin.spec.ts` runs against (`packages/server/src/testing/e2eServer.ts`), and
 * the test credentials of its bootstrap admin. Playwright's config starts it with these.
 */
export const ADMIN_E2E = {
  server: "http://localhost:3011",
  console: "http://localhost:3012",
  username: "root",
  // Test credentials for a throwaway in-memory server, never for real use
  password: "e2e-console-password",
  totpSecret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
  /** Where the server writes verification codes, one JSON line each. */
  outbox: join(tmpdir(), "chefe-e2e-contact-outbox.jsonl"),
} as const;

/** The environment Playwright starts that server with. */
export function adminServerEnv(): Record<string, string> {
  return {
    STORAGE_ENGINE: "local-memory",
    DATABASE_URL: "memory://",
    PORT: "3011",
    ADMIN_PORT: "3012",
    PUBLIC_URL: ADMIN_E2E.server,
    ADMIN_PUBLIC_URL: ADMIN_E2E.console,
    CONTACT_OUTBOX_FILE: ADMIN_E2E.outbox,
    E2E_ADMIN_USERNAME: ADMIN_E2E.username,
    E2E_ADMIN_PASSWORD: ADMIN_E2E.password,
    E2E_ADMIN_TOTP_SECRET: ADMIN_E2E.totpSecret,
  };
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The RFC 6238 code (SHA-1, 30 s, 6 digits) an authenticator app shows for `secret` at `now`. */
export function totpNow(secret: string, now = Date.now()): string {
  let bits = "";
  for (const char of secret) bits += BASE32.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(
    Array.from({ length: Math.floor(bits.length / 8) }, (_, i) =>
      parseInt(bits.slice(i * 8, i * 8 + 8), 2),
    ),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return value.toString().padStart(6, "0");
}
