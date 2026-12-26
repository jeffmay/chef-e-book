import {
  appendAccountEntries,
  applyServerUserDoc,
  approveDeviceRequest,
  createUserServerApi,
  getAccountLogYarray,
  getSyncFailures,
  joinFromNewDevice,
  linkServer,
  logIn,
  readUserAccount,
  signDeviceRequest,
  syncUserDoc,
  testDevice,
  testUser,
  testUserDoc,
  type AccountChange,
  type PasskeyAuthenticator,
  type TestDevice,
  type TestUser,
  type UserServerApi,
  ServerUrl,
} from "@recipe-book/shared";
import {
  addGroupMember,
  AiJobId,
  applyAiJobEvent,
  assignLicense,
  createGroup,
  insertServerUser,
  linkBookUser,
  UNLIMITED_LICENSE_KIND,
} from "@recipe-book/admin";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { fakeRunner } from "../../testing/fakeAiRunner.ts";
import { SoftAuthenticator, SoftKeychain } from "../../testing/softAuthenticator.ts";
import {
  CLIENT_ID,
  createAdminTestServer,
  createTestServer,
  ISSUER,
  RP_ID,
  WEB_ORIGIN,
  type TestServer,
} from "../../testing/testServer.ts";
import { testTransport, type CookieJar } from "../../testing/testTransport.ts";

/** One browser: its cookies for the server, and its passkey. */
function browser(server: TestServer, soft = new SoftAuthenticator(RP_ID, WEB_ORIGIN)) {
  const jar: CookieJar = new Map();
  const api = createUserServerApi({
    server: ISSUER,
    clientId: CLIENT_ID,
    transport: testTransport(server, jar),
  });
  const authenticator: PasskeyAuthenticator = {
    create: async (options) => soft.register({ challenge: String(options["challenge"]) }),
    get: async (options) => soft.authenticate({ challenge: String(options["challenge"]) }),
  };
  return { api, jar, soft, authenticator };
}

function signer(user: TestUser, device?: TestDevice) {
  return async (changes: ReadonlyDeep<AccountChange[]>) =>
    changes.map((change) => user.sign(change, device));
}

const ADA = testUser("ada", "Ada");

const Descriptors = type({ id: "string" }).array();
const PasskeyCreation = type({
  challenge: "string",
  user: { id: "string", name: "string" },
  "excludeCredentials?": Descriptors,
});
const PasskeyRequest = type({ challenge: "string", "allowCredentials?": Descriptors });

async function linked(server: TestServer) {
  const b = browser(server);
  const doc = testUserDoc(ADA);
  const result = await linkServer({
    api: b.api,
    authenticator: b.authenticator,
    sign: signer(ADA),
    doc,
    user_id: ADA.user_id,
    username: "ada",
    passkey_name: "Laptop",
  });
  if (!result.ok) throw new Error(`link failed: ${result.message}`);
  return { ...b, doc, account: result.account };
}

/** Unlinks the server as the app does: signed, sent there, then logged out. */
async function unlinked(server: TestServer) {
  const b = await linked(server);
  appendAccountEntries(
    b.doc,
    await signer(ADA)([{ change_type: "unlink_server", server: ISSUER }]),
  );
  expect(await syncUserDoc({ api: b.api, doc: b.doc, user_id: ADA.user_id })).toEqual({
    status: "synced",
  });
  await b.api.logout();
  return b;
}

/** Links again as the link form does. */
function relink(
  b: Awaited<ReturnType<typeof linked>>,
  authenticator: PasskeyAuthenticator = b.authenticator,
  username = "ada",
) {
  return linkServer({
    api: b.api,
    authenticator,
    sign: signer(ADA),
    doc: b.doc,
    user_id: ADA.user_id,
    username,
  });
}

/** What a browser does when the prompt is closed, or no passkey on the device fits. */
const noPasskey = () => Promise.reject(new Error("cancelled"));

/** What an authenticator does when it already holds a passkey the server lists to exclude. */
const alreadyHeld = () => {
  const error = new Error("The authenticator was previously registered");
  error.name = "InvalidStateError";
  return Promise.reject(error);
};

/** A second server, at its own address, for the same web app. */
const SECOND = ServerUrl.type.assert("https://other.example.com");

/** A browser and its device's authenticator, holding sessions with both servers. */
function twoServers() {
  const keychain = new SoftKeychain(RP_ID, WEB_ORIGIN);
  const at = (server: TestServer, url: ServerUrl) =>
    createUserServerApi({ server: url, clientId: CLIENT_ID, transport: testTransport(server) });
  const passkeys: PasskeyAuthenticator = {
    create: async (options) => keychain.register(PasskeyCreation.assert(options)),
    get: async (options) => keychain.authenticate(PasskeyRequest.assert(options)),
  };
  const first = createTestServer();
  const second = createTestServer({ PUBLIC_URL: SECOND });
  return {
    keychain,
    passkeys,
    doc: testUserDoc(ADA),
    first: { server: first, api: at(first, ISSUER) },
    second: { server: second, api: at(second, SECOND) },
  };
}

describe("linking a second server with the same authenticator", () => {
  const link = (t: ReturnType<typeof twoServers>, api: UserServerApi) =>
    linkServer({
      api,
      authenticator: t.passkeys,
      sign: signer(ADA),
      doc: t.doc,
      user_id: ADA.user_id,
      username: "ada",
    });

  it("makes a passkey for it and keeps the first server's", async () => {
    const t = twoServers();
    expect(await link(t, t.first.api)).toMatchObject({ ok: true });

    const result = await link(t, t.second.api);

    expect(result).toMatchObject({ ok: true, account: { servers: [ISSUER, SECOND] } });
    expect(t.keychain.names).toHaveLength(2);
    for (const { api } of [t.first, t.second]) {
      await api.logout();
      const login = await logIn({ api, authenticator: t.passkeys, username: "ada" });
      expect(login).toEqual({ ok: true, user_id: ADA.user_id });
    }
  });

  it("offers only the server's own passkey when linking it again", async () => {
    const t = twoServers();
    await link(t, t.first.api);
    await link(t, t.second.api);
    appendAccountEntries(
      t.doc,
      await signer(ADA)([{ change_type: "unlink_server", server: SECOND }]),
    );
    await t.second.api.logout();

    // The keychain would offer the first server's passkey if the second did not name its own.
    expect(await link(t, t.second.api)).toMatchObject({ ok: true });

    expect(t.keychain.names).toEqual(["ada @ sync.example.com", "ada @ other.example.com"]);
    expect(readUserAccount(t.doc, ADA.user_id)?.passkeys).toHaveLength(2);
  });
});

describe("linking a server again", () => {
  it("logs in with the old passkey and makes no second one", async () => {
    const server = createTestServer();
    const b = await unlinked(server);
    let made = 0;

    const result = await relink(b, {
      ...b.authenticator,
      create: (options) => {
        made++;
        return b.authenticator.create(options);
      },
    });

    expect(result).toMatchObject({ ok: true });
    expect(made).toBe(0);
    const account = readUserAccount(b.doc, ADA.user_id);
    expect(account?.servers).toEqual([ISSUER]);
    expect(account?.passkeys).toHaveLength(1);
    const copy = await b.api.syncUser();
    if (!copy.ok) throw new Error(copy.error);
    const there = new Y.Doc();
    Y.applyUpdate(there, Buffer.from(copy.value.update, "base64"));
    expect(readUserAccount(there, ADA.user_id)?.servers).toEqual([ISSUER]);
  });

  it("leaves the account alone when the prompt is cancelled, and can be tried again", async () => {
    const server = createTestServer();
    const b = await unlinked(server);
    const before = Y.encodeStateAsUpdate(b.doc);

    const cancelled = await relink(b, { create: noPasskey, get: noPasskey });

    expect(cancelled).toMatchObject({ ok: false, step: "passkey" });
    expect(cancelled.ok ? "" : cancelled.message).toMatch(/cancelled.*admin.*Book users/);
    expect(Y.encodeStateAsUpdate(b.doc)).toEqual(before);
    expect(await relink(b)).toMatchObject({ ok: true });
  });

  it("logs in the same way while the server is still listed but logged out", async () => {
    const server = createTestServer();
    const b = await linked(server);
    await b.api.logout();

    const result = await relink(b, { create: noPasskey, get: b.authenticator.get });

    expect(result).toMatchObject({ ok: true });
    expect(readUserAccount(b.doc, ADA.user_id)?.passkeys).toHaveLength(1);
    expect(await b.api.me()).toMatchObject({ ok: true });
  });

  it("only syncs when there is a session and the passkey is already held", async () => {
    const server = createTestServer();
    const b = await linked(server);

    const result = await relink(b, { create: alreadyHeld, get: noPasskey });

    expect(result).toMatchObject({ ok: true });
    expect(readUserAccount(b.doc, ADA.user_id)?.passkeys).toHaveLength(1);
  });

  it("says no passkey was made when one is already held and there is no session", async () => {
    const server = createTestServer();
    const b = browser(server);

    const result = await linkServer({
      api: b.api,
      authenticator: { create: alreadyHeld, get: noPasskey },
      sign: signer(ADA),
      doc: testUserDoc(ADA),
      user_id: ADA.user_id,
      username: "ada",
    });

    expect(result).toEqual({
      ok: false,
      step: "passkey",
      status: 0,
      message: "No passkey was made: The authenticator was previously registered",
    });
  });

  it("logs another user's passkey straight out again", async () => {
    const server = createTestServer();
    const b = await unlinked(server);
    const bob = testUser("bob", "Bob", testDevice("bob", 2));
    const other = browser(server);
    const bobs = await linkServer({
      api: other.api,
      authenticator: other.authenticator,
      sign: signer(bob),
      doc: testUserDoc(bob),
      user_id: bob.user_id,
      username: "bob",
    });
    expect(bobs).toMatchObject({ ok: true });
    const before = Y.encodeStateAsUpdate(b.doc);

    const result = await relink(b, other.authenticator);

    expect(result).toMatchObject({
      ok: false,
      step: "passkey",
      message: "That passkey belongs to another user. Use this user's passkey.",
    });
    expect(Y.encodeStateAsUpdate(b.doc)).toEqual(before);
    expect(await b.api.me()).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses a username taken by another user before asking for a passkey", async () => {
    const server = createTestServer();
    const b = await unlinked(server);
    const bob = testUser("bob", "Bob", testDevice("bob", 2));
    const other = browser(server);
    await linkServer({
      api: other.api,
      authenticator: other.authenticator,
      sign: signer(bob),
      doc: testUserDoc(bob),
      user_id: bob.user_id,
      username: "bob",
    });
    const before = Y.encodeStateAsUpdate(b.doc);

    const result = await relink(b, { create: noPasskey, get: noPasskey }, "bob");

    expect(result).toMatchObject({ ok: false, step: "username", status: 409 });
    expect(Y.encodeStateAsUpdate(b.doc)).toEqual(before);
  });

  it("joins afresh with a new passkey once an admin has removed the book user", async () => {
    const server = await createAdminTestServer();
    const b = await unlinked(server);
    const { directory } = server;
    if (directory === undefined) throw new Error("no directory without an admin database");
    await directory.remove(ADA.user_id);

    // The old passkey is gone, so another authenticator makes the new one.
    const result = await relink(b, browser(server).authenticator);

    expect(result).toMatchObject({ ok: true });
    expect(readUserAccount(b.doc, ADA.user_id)?.passkeys).toHaveLength(2);
    expect(await b.api.me()).toMatchObject({ ok: true });
  });

  it("replaces the removed passkey on the authenticator that still holds it", async () => {
    const server = await createAdminTestServer();
    const b = await unlinked(server);
    const keychain = new SoftKeychain(RP_ID, WEB_ORIGIN);
    const passkeys: PasskeyAuthenticator = {
      create: async (options) => keychain.register(PasskeyCreation.assert(options)),
      get: async (options) => keychain.authenticate(PasskeyRequest.assert(options)),
    };
    const { directory } = server;
    if (directory === undefined) throw new Error("no directory without an admin database");
    await directory.remove(ADA.user_id);
    expect(await relink(b, passkeys)).toMatchObject({ ok: true });
    await directory.remove(ADA.user_id);

    // The account still lists that passkey, but the server no longer holds it, so does not
    // exclude it: the authenticator makes a new one in its place.
    expect(await relink(b, passkeys)).toMatchObject({ ok: true });

    expect(keychain.names).toEqual(["ada @ sync.example.com"]);
  });
});

describe("linking a server", () => {
  it("joins with a username and passkey, signs the passkey in, and logs in", async () => {
    const server = createTestServer();
    const { api, doc, account, jar } = await linked(server);
    expect(account.username).toBe("ada");
    expect(account.servers).toEqual([ISSUER]);
    expect(account.passkeys.map((p) => p.name)).toEqual(["Laptop"]);
    expect(readUserAccount(doc, ADA.user_id)).toEqual(account);
    expect([...jar.keys()].sort()).toEqual(["chefe_at.0", "chefe_at.1", "chefe_rt"]);
    const me = await api.me();
    expect(me).toEqual({ ok: true, value: { user_id: ADA.user_id, name: "Ada", username: "ada" } });
  });

  it("leaves the account untouched when the username is taken", async () => {
    const server = createTestServer();
    await linked(server);
    const bob = testUser("bob", "Bob", testDevice("bob", 2));
    const b = browser(server);
    const doc = testUserDoc(bob);
    const before = Y.encodeStateAsUpdate(doc);
    const result = await linkServer({
      api: b.api,
      authenticator: b.authenticator,
      sign: signer(bob),
      doc,
      user_id: bob.user_id,
      username: "ada",
    });
    expect(result).toMatchObject({ ok: false, step: "username", status: 409 });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it("refuses a username the account model does not allow before asking the server", async () => {
    const server = createTestServer();
    const b = browser(server);
    const result = await linkServer({
      api: b.api,
      authenticator: b.authenticator,
      sign: signer(ADA),
      doc: testUserDoc(ADA),
      user_id: ADA.user_id,
      username: "A",
    });
    expect(result).toMatchObject({ ok: false, step: "username", status: 0 });
  });

  it("leaves the account untouched when no passkey is made", async () => {
    const server = createTestServer();
    const b = browser(server);
    const doc = testUserDoc(ADA);
    const before = Y.encodeStateAsUpdate(doc);
    const result = await linkServer({
      api: b.api,
      authenticator: {
        create: () => Promise.reject(new Error("cancelled")),
        get: b.authenticator.get,
      },
      sign: signer(ADA),
      doc,
      user_id: ADA.user_id,
      username: "ada",
    });
    expect(result).toMatchObject({ ok: false, step: "passkey" });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it("says the server could not be reached", async () => {
    const api = createUserServerApi({
      server: ISSUER,
      clientId: CLIENT_ID,
      transport: () => Promise.reject(new Error("offline")),
    });
    const result = await linkServer({
      api,
      authenticator: browser(createTestServer()).authenticator,
      sign: signer(ADA),
      doc: testUserDoc(ADA),
      user_id: ADA.user_id,
      username: "ada",
    });
    expect(result).toMatchObject({ ok: false, step: "server", status: 0 });
    if (!result.ok) expect(result.message).toContain("could not be reached");
  });
});

describe("two users sharing a browser", () => {
  it("never syncs one user's account with the other's session", async () => {
    const server = createTestServer();
    const ada = await linked(server);
    const bob = testUser("bob", "Bob", testDevice("bob", 2));
    const bobDoc = testUserDoc(bob);
    // Bob uses the same browser, so Ada's session cookie is the one it sends.
    const asBob = createUserServerApi({
      server: ISSUER,
      clientId: CLIENT_ID,
      transport: testTransport(server, ada.jar),
      userId: bob.user_id,
    });
    expect(await syncUserDoc({ api: asBob, doc: bobDoc, user_id: bob.user_id })).toEqual({
      status: "logged_out",
    });
    expect(getSyncFailures(bobDoc)).toEqual([]);
    expect(await asBob.me()).toMatchObject({ ok: false, status: 401 });

    // Joining as Bob still works: the other user's session is simply not used for him.
    const joined = await linkServer({
      api: asBob,
      authenticator: browser(server).authenticator,
      sign: signer(bob),
      doc: bobDoc,
      user_id: bob.user_id,
      username: "bob",
    });
    expect(joined).toMatchObject({ ok: true });
    expect(await asBob.me()).toMatchObject({ ok: true, value: { user_id: bob.user_id } });
  });

  it("acts for the user named, when the session is theirs", async () => {
    const server = createTestServer();
    const ada = await linked(server);
    const asAda = createUserServerApi({
      server: ISSUER,
      clientId: CLIENT_ID,
      transport: testTransport(server, ada.jar),
      userId: ADA.user_id,
    });
    expect(await syncUserDoc({ api: asAda, doc: ada.doc, user_id: ADA.user_id })).toEqual({
      status: "synced",
    });
  });
});

describe("syncing the account", () => {
  it("sends a rename and gets the server's copy back", async () => {
    const server = createTestServer();
    const { api, doc } = await linked(server);
    appendAccountEntries(doc, [ADA.sign({ change_type: "rename_user", name: "Ada L." })]);
    expect(await syncUserDoc({ api, doc, user_id: ADA.user_id })).toEqual({ status: "synced" });
    expect(await api.me()).toMatchObject({ ok: true, value: { name: "Ada L." } });
  });

  it("refreshes an expired access token by itself", async () => {
    const server = createTestServer();
    const { api, doc } = await linked(server);
    server.clock.now += 2 * 3600_000;
    expect(await syncUserDoc({ api, doc, user_id: ADA.user_id })).toEqual({ status: "synced" });
  });

  it("asks to log in again when the session is gone", async () => {
    const server = createTestServer();
    const { api, doc, jar } = await linked(server);
    jar.clear();
    expect(await syncUserDoc({ api, doc, user_id: ADA.user_id })).toEqual({ status: "logged_out" });
  });

  it("records a refusal on the user and clears it once a sync works", async () => {
    const server = createTestServer();
    const { api, doc } = await linked(server);
    // Another user's entry cannot verify on this account, so the server refuses the update.
    const forged = new Y.Doc();
    Y.applyUpdate(forged, Y.encodeStateAsUpdate(doc));
    const mallory = testUser("ada", "Mallory", testDevice("mallory", 7));
    getAccountLogYarray(forged).push([
      mallory.sign({ change_type: "rename_user", name: "Mallory" }),
    ]);
    const outcome = await syncUserDoc({ api, doc: forged, user_id: ADA.user_id, now: 42 });
    expect(outcome.status).toBe("refused");
    expect(getSyncFailures(forged)).toEqual([
      expect.objectContaining({ server: ISSUER, operation: "sync_user", failed_at: 42 }),
    ]);

    expect(await syncUserDoc({ api, doc, user_id: ADA.user_id })).toEqual({ status: "synced" });
    expect(getSyncFailures(doc)).toEqual([]);
  });

  it("keeps this device's entries when a server sends an older copy", () => {
    const doc = testUserDoc(ADA, [ADA.sign({ change_type: "rename_user", name: "Ada L." })]);
    expect(
      applyServerUserDoc(doc, ADA.user_id, Y.encodeStateAsUpdate(testUserDoc(ADA))),
    ).toBeNull();
    expect(readUserAccount(doc, ADA.user_id)?.name).toBe("Ada L.");
  });

  it("refuses a server copy holding an entry that does not verify, applying none of it", () => {
    const doc = testUserDoc(ADA);
    const forged = testUserDoc(ADA);
    const mallory = testDevice("mallory", 7);
    appendAccountEntries(forged, [ADA.sign({ change_type: "rename_user", name: "Ada L." })]);
    getAccountLogYarray(forged).push([
      ADA.sign({ change_type: "rename_user", name: "M" }, mallory),
    ]);
    const before = Y.encodeStateAsUpdate(doc);
    expect(applyServerUserDoc(doc, ADA.user_id, Y.encodeStateAsUpdate(forged))).not.toBeNull();
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });
});

describe("a new device", () => {
  const TABLET = testDevice("tablet", 9, 5_000);

  async function joinTablet(server: TestServer, laptop: Awaited<ReturnType<typeof linked>>) {
    const tablet = browser(server, laptop.soft);
    const joined = await joinFromNewDevice({
      api: tablet.api,
      authenticator: tablet.authenticator,
      username: "ada",
      key: { device: TABLET.key, secret_key: TABLET.secret_key },
      now: server.clock.now,
    });
    if (!joined.ok) throw new Error(`join failed: ${joined.message}`);
    return { ...tablet, ...joined };
  }

  it("logs in with the passkey, reads the account, and waits for approval", async () => {
    const server = createTestServer();
    const laptop = await linked(server);
    const tablet = await joinTablet(server, laptop);
    expect(tablet.account.devices.map((d) => d.device_id)).toEqual([ADA.device.key.device_id]);

    const waiting = await laptop.api.deviceRequests();
    expect(waiting.ok && waiting.value.requests).toHaveLength(1);
    if (!waiting.ok) throw new Error(waiting.error);
    const [request] = waiting.value.requests;
    if (request === undefined) throw new Error("no request");

    const approved = await approveDeviceRequest({
      user_id: ADA.user_id,
      request,
      sign: signer(ADA),
      doc: laptop.doc,
    });
    expect(approved).toMatchObject({ ok: true, device: { device_id: TABLET.key.device_id } });
    expect(await syncUserDoc({ api: laptop.api, doc: laptop.doc, user_id: ADA.user_id })).toEqual({
      status: "synced",
    });
    const after = await laptop.api.deviceRequests();
    expect(after.ok && after.value.requests).toEqual([]);

    // The tablet now syncs and can sign changes of its own.
    expect(await syncUserDoc({ api: tablet.api, doc: tablet.doc, user_id: ADA.user_id })).toEqual({
      status: "synced",
    });
    appendAccountEntries(tablet.doc, [
      ADA.sign({ change_type: "rename_user", name: "Ada!" }, TABLET),
    ]);
    expect(await syncUserDoc({ api: tablet.api, doc: tablet.doc, user_id: ADA.user_id })).toEqual({
      status: "synced",
    });
  });

  it("can be declined", async () => {
    const server = createTestServer();
    const laptop = await linked(server);
    await joinTablet(server, laptop);
    expect(await laptop.api.deleteDeviceRequest(TABLET.key.device_id)).toEqual({
      ok: true,
      value: null,
    });
    const after = await laptop.api.deviceRequests();
    expect(after.ok && after.value.requests).toEqual([]);
    expect(await laptop.api.deleteDeviceRequest(TABLET.key.device_id)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("refuses a request for another user, or from a device already on the account", async () => {
    const server = createTestServer();
    const laptop = await linked(server);
    const forOther = signDeviceRequest({
      user_id: testUser("bob", "Bob").user_id,
      device: TABLET.key,
      secret_key: TABLET.secret_key,
    });
    expect(await laptop.api.requestDevice(forOther)).toMatchObject({ ok: false, status: 403 });
    const already = signDeviceRequest({
      user_id: ADA.user_id,
      device: ADA.device.key,
      secret_key: ADA.device.secret_key,
    });
    expect(await laptop.api.requestDevice(already)).toMatchObject({ ok: false, status: 409 });
  });

  it("refuses a request whose signature is not from the device it names", async () => {
    const server = createTestServer();
    const laptop = await linked(server);
    const signed = signDeviceRequest({
      user_id: ADA.user_id,
      device: TABLET.key,
      secret_key: testDevice("other", 11).secret_key,
    });
    expect(await laptop.api.requestDevice(signed)).toMatchObject({ ok: false, status: 400 });
  });

  it("forgets requests after a week", async () => {
    const server = createTestServer();
    const laptop = await linked(server);
    await joinTablet(server, laptop);
    server.clock.now += 8 * 24 * 3600_000;
    await logIn({ api: laptop.api, authenticator: laptop.authenticator, username: "ada" });
    const after = await laptop.api.deviceRequests();
    expect(after.ok && after.value.requests).toEqual([]);
  });
});

describe("asking for a license through the client", () => {
  it("adds and verifies a contact, asks, withdraws, and links another book user by code", async () => {
    const server = await createAdminTestServer();
    const { api } = await linked(server);

    expect(await api.serverUser()).toEqual({ ok: true, value: { server_user: null } });
    const kinds = await api.licenseKinds();
    if (!kinds.ok) throw new Error(kinds.error);
    const [kind] = kinds.value.kinds;
    if (kind === undefined) throw new Error("No license kind");

    const added = await api.addContact({ kind: "email", value: "ada@example.com" });
    if (!added.ok) throw new Error(added.error);
    expect((await api.verifyContact(added.value.contact.id, "000000x")).ok).toBe(false);
    const verified = await api.verifyContact(
      added.value.contact.id,
      server.outbox.at(-1)?.code ?? "",
    );
    expect(verified).toMatchObject({ ok: true, value: { contact: { verified: true } } });
    expect(await api.contacts()).toMatchObject({
      ok: true,
      value: { contacts: [{ verified: true }] },
    });

    const asked = await api.requestLicense({
      license_kind_id: kind.id,
      contact_id: added.value.contact.id,
    });
    if (!asked.ok) throw new Error(asked.error);
    expect(await api.licenseRequests()).toMatchObject({
      ok: true,
      value: { requests: [{ id: asked.value.request.id, status: "pending" }] },
    });
    expect(await api.withdrawLicenseRequest(asked.value.request.id)).toEqual({
      ok: true,
      value: null,
    });
    expect(await api.serverUser()).toMatchObject({
      ok: true,
      value: { server_user: { username: "ada", licensed: false, licenses: [] } },
    });

    const code = await api.makeLinkCode();
    if (!code.ok) throw new Error(code.error);
    const bob = testUser("bob", "Bob");
    const b = browser(server);
    const bobLinked = await linkServer({
      api: b.api,
      authenticator: b.authenticator,
      sign: signer(bob),
      doc: testUserDoc(bob),
      user_id: bob.user_id,
      username: "bob",
      passkey_name: "Phone",
    });
    if (!bobLinked.ok) throw new Error(bobLinked.message);
    expect(await b.api.link(code.value.code)).toMatchObject({
      ok: true,
      value: { server_user: { username: "ada" } },
    });
    expect(await b.api.unlink()).toEqual({ ok: true, value: null });
    expect(await b.api.serverUser()).toEqual({ ok: true, value: { server_user: null } });
    expect(await api.deleteContact(added.value.contact.id)).toEqual({ ok: true, value: null });
    await server.adminDb.close();
  });
});

describe("running Server AI through the client", () => {
  it("starts a licensed job, runs its steps, hears that it is paused, and finishes it", async () => {
    const { runner } = fakeRunner(() => ({
      answers: [{ item: 1, decision: "existing", candidate: 1 }],
    }));
    const server = await createAdminTestServer({}, { aiRunner: runner });
    const { api } = await linked(server);
    const organize = (jobId: string) =>
      api.organizeIngredients({
        job_id: jobId,
        items: [{ id: "a", name: "Cheddar Cheese", candidates: [{ id: "c", name: "Cheese" }] }],
      });

    expect(await api.aiStatus()).toEqual({
      ok: true,
      value: {
        available: true,
        engine: "ollama",
        model: "fake",
        jobs: true,
        license_required: true,
      },
    });
    const job = { kind: "organize_ingredients", book_id: "book-1" } as const;
    expect(await api.startAiJob(job)).toMatchObject({
      ok: false,
      status: 403,
      reason: "unlicensed",
    });

    const now = server.clock.now;
    const user = await insertServerUser(server.adminDb, { username: "ada" }, now);
    await linkBookUser(server.adminDb, ADA.user_id, user.id, "admin", now);
    const group = await createGroup(server.adminDb, "Ada", undefined, now);
    if (group === undefined) throw new Error("No group");
    await addGroupMember(server.adminDb, group.id, user.id, undefined, now);
    await assignLicense(server.adminDb, {
      group_id: group.id,
      license_kind_id: UNLIMITED_LICENSE_KIND,
      starts_at: 1,
    });

    const started = await api.startAiJob(job);
    if (!started.ok) throw new Error(started.error);
    expect(started.value).toMatchObject({ group_name: "Ada", license_name: "unlimited" });
    const jobId = AiJobId.type.assert(started.value.job_id);
    expect(await organize(jobId)).toMatchObject({
      ok: true,
      value: { suggestions: [{ item_id: "a", parent_id: "c" }] },
    });

    await applyAiJobEvent(server.adminDb, jobId, "pause", now);
    expect(await organize(jobId)).toMatchObject({ ok: false, status: 409, reason: "paused" });

    expect(await api.finishAiJob(jobId)).toEqual({ ok: true, value: null });
    expect(await organize(jobId)).toMatchObject({ ok: false, reason: "stopped" });
    await server.adminDb.close();
  });
});
