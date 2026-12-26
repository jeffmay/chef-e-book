import { ServerUrl, testUser, Username, type Passkey, type UserAccount } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { authenticationOptions, isUserHandle, registrationOptions } from "../passkeys.ts";

const FIRST = ServerUrl.type.assert("https://sync.example.com");
const SECOND = ServerUrl.type.assert("https://example.org/chefe");
const RP = { id: "app.example.com", name: "Recipe Book", origins: ["https://app.example.com"] };
const ADA = testUser("ada", "Ada");

const PASSKEY = {
  credential_id: "Y3JlZGVudGlhbA",
  public_key: "a2V5",
  algorithm: -7,
  rp_id: RP.id,
  name: "Laptop",
  transports: ["internal"],
  added_at: 1_800_000_000_000,
} satisfies Passkey;

const account = {
  id: ADA.user_id,
  name: "Ada",
  username: Username.type.assert("ada"),
  devices: [],
  known_device_ids: [],
  servers: [FIRST, SECOND],
  passkeys: [PASSKEY],
  created_at: 0,
  updated_at: 0,
} satisfies UserAccount & { username: string };

/** A user id as the handle passkeys carried before each server had its own. */
const oldHandle = Buffer.from(ADA.user_id).toString("base64url");

describe("registrationOptions", () => {
  it("gives each server its own user handle, so its passkey replaces no other server's", async () => {
    const first = await registrationOptions(RP, FIRST, account, []);
    const second = await registrationOptions(RP, SECOND, account, []);

    expect(first.user.id).not.toBe(second.user.id);
    expect(first.user.id).not.toBe(oldHandle);
    expect((await registrationOptions(RP, FIRST, account, [])).user.id).toBe(first.user.id);
  });

  it("names the server in what a passkey picker shows", async () => {
    const options = await registrationOptions(RP, SECOND, account, []);

    expect(options.user).toMatchObject({
      name: "ada @ example.org/chefe",
      displayName: "Ada @ example.org/chefe",
    });
  });

  it("excludes only the passkeys the server holds, not the rest of the account's", async () => {
    expect((await registrationOptions(RP, SECOND, account, [])).excludeCredentials).toEqual([]);

    const held = await registrationOptions(RP, FIRST, account, [PASSKEY]);
    expect(held.excludeCredentials).toEqual([
      { id: PASSKEY.credential_id, transports: ["internal"], type: "public-key" },
    ]);
  });
});

describe("authenticationOptions", () => {
  it("allows the given passkeys of this web app, or any when there are none", async () => {
    const elsewhere = { ...PASSKEY, credential_id: "b3RoZXI", rp_id: "other.example.com" };

    const some = await authenticationOptions(RP, [PASSKEY, elsewhere]);

    expect(some.allowCredentials?.map((c) => c.id)).toEqual([PASSKEY.credential_id]);
    expect((await authenticationOptions(RP, [])).allowCredentials).toEqual([]);
  });
});

describe("isUserHandle", () => {
  it("accepts this user's handle for this server, or one from before", async () => {
    const { user } = await registrationOptions(RP, FIRST, account, []);

    expect(isUserHandle(user.id, ADA.user_id, FIRST)).toBe(true);
    expect(isUserHandle(oldHandle, ADA.user_id, FIRST)).toBe(true);
  });

  it("refuses another server's handle, and another user's", async () => {
    const { user } = await registrationOptions(RP, FIRST, account, []);

    expect(isUserHandle(user.id, ADA.user_id, SECOND)).toBe(false);
    expect(isUserHandle(user.id, testUser("bob", "Bob").user_id, FIRST)).toBe(false);
  });
});
