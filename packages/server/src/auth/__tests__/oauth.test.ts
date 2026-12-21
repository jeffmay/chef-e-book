import { fixedId, UserId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { LocalMemoryStore } from "../../storage/localMemory.ts";
import { NetlifyBlobStore } from "../../storage/netlifyBlobs.ts";
import { FakeBlobs } from "../../testing/fakeBlobs.ts";
import { AuthorizationCodes, pkceChallenge, RefreshTokens } from "../oauth.ts";

const userId = fixedId(UserId, "user-1");
const verifier = "v".repeat(43);
const pkce = {
  client_id: "web",
  code_challenge: pkceChallenge(verifier),
  code_challenge_method: "S256" as const,
};

describe("pkceChallenge", () => {
  it("matches the RFC 7636 appendix B example", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});

describe("AuthorizationCodes", () => {
  it("redeems a code once, for the matching client and verifier", async () => {
    const codes = new AuthorizationCodes();
    const code = await codes.issue(userId, pkce);
    expect(await codes.redeem(code, "web", verifier)).toBe(userId);
    expect(await codes.redeem(code, "web", verifier)).toBeUndefined();
  });

  it("spends a code even when the verifier is wrong", async () => {
    const codes = new AuthorizationCodes();
    const code = await codes.issue(userId, pkce);
    expect(await codes.redeem(code, "web", "w".repeat(43))).toBeUndefined();
    expect(await codes.redeem(code, "web", verifier)).toBeUndefined();
  });

  it("refuses another client and a malformed verifier", async () => {
    const codes = new AuthorizationCodes();
    expect(await codes.redeem(await codes.issue(userId, pkce), "other", verifier)).toBeUndefined();
    expect(await codes.redeem(await codes.issue(userId, pkce), "web", "short")).toBeUndefined();
  });

  it("expires a code after a minute", async () => {
    const clock = { now: 0 };
    const codes = new AuthorizationCodes(() => clock.now);
    const code = await codes.issue(userId, pkce);
    clock.now = 60_000;
    expect(await codes.redeem(code, "web", verifier)).toBeUndefined();
  });
});

describe("RefreshTokens", () => {
  it("rotates a token into a new one and spends the old", async () => {
    const tokens = new RefreshTokens(new LocalMemoryStore(), 1000);
    const first = await tokens.issue(userId, "web");
    const rotated = await tokens.rotate(first, "web");
    expect(rotated?.user_id).toBe(userId);
    expect(rotated?.token).not.toBe(first);
    expect(await tokens.rotate(first, "web")).toBeUndefined();
  });

  it("lets only one of two concurrent rotations of the same token succeed", async () => {
    const tokens = new RefreshTokens(new LocalMemoryStore(), 1000);
    const token = await tokens.issue(userId, "web");
    const results = await Promise.all([tokens.rotate(token, "web"), tokens.rotate(token, "web")]);
    expect(results.filter((r) => r !== undefined)).toHaveLength(1);
  });

  it("refuses an expired token, another client's, and a revoked one", async () => {
    const clock = { now: 0 };
    const tokens = new RefreshTokens(new LocalMemoryStore(), 1000, () => clock.now);
    const expiring = await tokens.issue(userId, "web");
    clock.now = 1000;
    expect(await tokens.rotate(expiring, "web")).toBeUndefined();
    expect(await tokens.rotate(await tokens.issue(userId, "web"), "other")).toBeUndefined();
    const revoked = await tokens.issue(userId, "web");
    await tokens.revoke(revoked);
    expect(await tokens.rotate(revoked, "web")).toBeUndefined();
  });

  it("stores only a hash of the token", async () => {
    const store = new LocalMemoryStore();
    const token = await new RefreshTokens(store, 1000).issue(userId, "web");
    expect(await store.load(`refresh-${token}`)).toBeNull();
  });
});

describe("RefreshTokens spent by compare-and-swap, not a lock", () => {
  /** Several "instances", each with its own RefreshTokens (so no shared lock), over one Blobs service. */
  function instances(count: number) {
    const blobs = new FakeBlobs({ yields: 3 });
    const store = new NetlifyBlobStore("site", "chefe-test", "", blobs);
    return {
      blobs,
      store,
      made: Array.from({ length: count }, () => new RefreshTokens(store, 1000)),
    };
  }

  it("lets exactly one of many instances rotate a token, and spends it for the rest", async () => {
    const { made } = instances(6);
    const token = await made[0]?.issue(userId, "web");
    expect(token).toBeDefined();
    const results = await Promise.all(
      made.flatMap((tokens) => [
        tokens.rotate(token ?? "", "web"),
        tokens.rotate(token ?? "", "web"),
      ]),
    );
    expect(results.filter((r) => r !== undefined)).toHaveLength(1);
    expect(await made[1]?.rotate(token ?? "", "web")).toBeUndefined();
  });

  it("hands the new token on, so another instance can rotate it", async () => {
    const { made } = instances(2);
    const first = await made[0]?.issue(userId, "web");
    const second = await made[0]?.rotate(first ?? "", "web");
    expect((await made[1]?.rotate(second?.token ?? "", "web"))?.user_id).toBe(userId);
  });

  it("does not spend a token on a write that only claims to have won, so a retry works", async () => {
    const { made, blobs } = instances(1);
    const token = (await made[0]?.issue(userId, "web")) ?? "";
    blobs.inject("claims_win_without_writing");
    expect(await made[0]?.rotate(token, "web")).toBeUndefined();
    expect((await made[0]?.rotate(token, "web"))?.user_id).toBe(userId);
  });

  it("spends a token even when it is presented by the wrong client", async () => {
    const { made } = instances(1);
    const token = (await made[0]?.issue(userId, "web")) ?? "";
    expect(await made[0]?.rotate(token, "other")).toBeUndefined();
    expect(await made[0]?.rotate(token, "web")).toBeUndefined();
  });

  it("treats a record it cannot read as no token", async () => {
    const { made, blobs } = instances(1);
    const token = (await made[0]?.issue(userId, "web")) ?? "";
    for (const key of [...blobs.entries.keys()]) blobs.put(key, "not json");
    expect(await made[0]?.rotate(token, "web")).toBeUndefined();
  });
});
