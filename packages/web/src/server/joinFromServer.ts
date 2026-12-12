import {
  joinFromNewDevice,
  type PasskeyAuthenticator,
  type ServerUrl,
  type UserServerApi,
} from "@recipe-book/shared";
import { adoptDeviceUser, newDeviceKey } from "../storage/userDatabases.ts";
import type { UserRegistryEntry } from "../storage/userRegistry.ts";
import { browserPasskeys, discoverServer, userServerApi } from "./userServerClient.ts";

export type JoinDeps = {
  apiFor: (server: ServerUrl) => UserServerApi;
  authenticator: PasskeyAuthenticator;
  discover: typeof discoverServer;
};

const BROWSER_DEPS: JoinDeps = {
  apiFor: userServerApi,
  authenticator: browserPasskeys,
  discover: discoverServer,
};

export type JoinOutcome = { ok: true; entry: UserRegistryEntry } | { ok: false; message: string };

/**
 * Brings an account made on another device to this one: logs in to the server at `address` with
 * a passkey, keeps the account here with a new key for this device, and asks the user's other
 * devices (through the server) to approve that key. `isKnown` says whether the user is already on
 * this device, in which case nothing is stored.
 */
export async function joinFromServer(
  address: string,
  username: string,
  isKnown: (entry: { id: string }) => boolean,
  deps: JoinDeps = BROWSER_DEPS,
): Promise<JoinOutcome> {
  const found = await deps.discover(address);
  if (!found.ok) return found;
  const now = Date.now();
  const key = newDeviceKey(now);
  const joined = await joinFromNewDevice({
    api: deps.apiFor(found.server),
    authenticator: deps.authenticator,
    ...(username.trim() !== "" && { username: username.trim() }),
    key,
    now,
  });
  if (!joined.ok) return { ok: false, message: joined.message };
  if (isKnown({ id: joined.user_id })) {
    await deps.apiFor(found.server).deleteDeviceRequest(key.device_id);
    return { ok: false, message: `${joined.account.name} is already on this device.` };
  }
  try {
    const entry = await adoptDeviceUser({ user_id: joined.user_id, key, doc: joined.doc, now });
    return { ok: true, entry };
  } catch (e) {
    return {
      ok: false,
      message: `The account could not be kept on this device: ${e instanceof Error ? e.message : String(e)}`,
    };
  } finally {
    joined.doc.destroy();
  }
}
