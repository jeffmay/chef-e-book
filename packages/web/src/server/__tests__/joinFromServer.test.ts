import { readUserAccount, ServerUrl, testUser, testUserDoc, Username } from "@recipe-book/shared";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { loadDeviceKey } from "../../storage/deviceKeyStore.ts";
import { loadUserDoc } from "../../storage/userDatabases.ts";
import { joinFromServer, type JoinDeps } from "../joinFromServer.ts";
import { fakeAuthenticator, fakeUserServer, FAKE_PASSKEY } from "./fakeUserServer.ts";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const ADA = testUser("ada", "Ada");

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
});

/** A server Ada joined from her laptop. */
function serverWithAda() {
  const fake = fakeUserServer(SERVER);
  fake.seed(
    ADA.user_id,
    testUserDoc(ADA, [
      ADA.sign({ change_type: "set_username", username: Username.type.assert("ada") }),
      ADA.sign({ change_type: "link_server", server: SERVER }),
      ADA.sign({ change_type: "add_passkey", passkey: FAKE_PASSKEY }),
    ]),
  );
  const deps: JoinDeps = {
    apiFor: () => fake.api,
    authenticator: fakeAuthenticator,
    discover: async () => ({ ok: true, server: SERVER }),
  };
  return { fake, deps };
}

describe("joinFromServer", () => {
  it("brings the account here with a new key and asks the other devices to approve it", async () => {
    const { fake, deps } = serverWithAda();
    const outcome = await joinFromServer(SERVER, "ada", () => false, deps);
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.entry).toMatchObject({
      id: ADA.user_id,
      name: "Ada",
      has_short_password: false,
    });

    const key = await loadDeviceKey(ADA.user_id);
    expect(key?.device_id).toBe(outcome.entry.device_id);
    const user = await loadUserDoc(ADA.user_id);
    try {
      expect(readUserAccount(user.doc, ADA.user_id)?.username).toBe("ada");
    } finally {
      await user.dispose();
    }
    expect(fake.requests.get(ADA.user_id)).toHaveLength(1);
  });

  it("stores nothing and withdraws the request when the user is already here", async () => {
    const { fake, deps } = serverWithAda();
    const outcome = await joinFromServer(SERVER, "", () => true, deps);
    expect(outcome).toEqual({ ok: false, message: "Ada is already on this device." });
    expect(await loadDeviceKey(ADA.user_id)).toBeUndefined();
    expect(fake.requests.get(ADA.user_id)).toEqual([]);
  });

  it("says why when the server is not found or the passkey is not accepted", async () => {
    const { deps } = serverWithAda();
    expect(
      await joinFromServer("nowhere", "", () => false, {
        ...deps,
        discover: async () => ({ ok: false, message: "not a server" }),
      }),
    ).toEqual({ ok: false, message: "not a server" });
    const empty = fakeUserServer(SERVER);
    expect(
      await joinFromServer(SERVER, "", () => false, { ...deps, apiFor: () => empty.api }),
    ).toEqual({ ok: false, message: "The passkey was not accepted." });
  });
});
