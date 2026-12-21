import { fixedId, UserId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { parseServerConfig } from "../../config.ts";
import { createMemoryCoordination } from "../../coordination/coordination.ts";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { ISSUER, RP_ID, WEB_ORIGIN } from "../../testing/testServer.ts";
import { pkceChallenge } from "../oauth.ts";
import { createAuthServices } from "../services.ts";
import { SigningKeyRing } from "../signingKeys.ts";

const userId = fixedId(UserId, "shared-user");
const verifier = "v".repeat(43);
const pkce = {
  client_id: "chefe-web",
  code_challenge: pkceChallenge(verifier),
  code_challenge_method: "S256",
} as const;

/** Two instances of the server over the same stores and the same coordination. */
function twoInstances() {
  const config = parseServerConfig({
    PUBLIC_URL: ISSUER,
    CORS_ORIGINS: WEB_ORIGIN,
    WEBAUTHN_RP_ID: RP_ID,
    STORAGE_ENGINE: "local-memory",
  });
  const stores = { users: new LocalMemoryStore(), auth_state: new LocalMemoryStore() };
  const ring = SigningKeyRing.generate(Date.now());
  const coordination = createMemoryCoordination();
  const build = () =>
    createAuthServices(config, stores, () => ring, Date.now, undefined, coordination);
  return { one: build(), other: build() };
}

describe("two instances sharing a Coordination", () => {
  it("redeems an authorization code issued on one, once, on the other", async () => {
    const { one, other } = twoInstances();
    const code = await one.codes.issue(userId, pkce);
    expect(await other.codes.redeem(code, "chefe-web", verifier)).toBe(userId);
    expect(await one.codes.redeem(code, "chefe-web", verifier)).toBeUndefined();
  });

  it("takes a login challenge started on one, once, on the other", async () => {
    const { one, other } = twoInstances();
    await one.logins.put("login-1", { challenge: "abc" }, 60_000);
    expect(await other.logins.take("login-1")).toEqual({ challenge: "abc" });
    expect(await one.logins.take("login-1")).toBeUndefined();
  });

  it("shares a pending registration, with its bytes, between instances", async () => {
    const { one, other } = twoInstances();
    const state = Uint8Array.from([1, 2, 3]);
    await one.registrations.put(
      "reg-1",
      { user_id: userId, state, challenge: "c", pkce, existing_user: false },
      60_000,
    );
    expect((await other.registrations.peek("reg-1"))?.state).toEqual(state);
  });

  it("runs work for one key one at a time across instances", async () => {
    const { one, other } = twoInstances();
    const log: string[] = [];
    const work = (name: string) => async () => {
      log.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 1));
      log.push(`end ${name}`);
    };
    const locks = [one.coordination.locks("users"), other.coordination.locks("users")] as const;
    await Promise.all([locks[0].run("k", work("a")), locks[1].run("k", work("b"))]);
    expect(log).toEqual(["start a", "end a", "start b", "end b"]);
  });
});
