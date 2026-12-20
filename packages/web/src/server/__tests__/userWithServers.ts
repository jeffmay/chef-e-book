import {
  DeviceId,
  fixedId,
  type ServerUrl,
  type UserId,
  type UserServerApi,
} from "@recipe-book/shared";
import * as Y from "yjs";
import type { UserContextValue } from "../../contexts/userContext.ts";
import type { LinkedServer, LinkedServersStore } from "../../hooks/useLinkedServers.ts";

/** A linked server, with a session there unless it says otherwise. */
export const linkedServer = (
  server: ServerUrl,
  state: "idle" | "logged_out" = "idle",
): LinkedServer => ({
  server,
  status: { state },
  device_requests: [],
});

/** A signed-in user with these linked servers, for what only reads the servers and their APIs. */
export function userWithServers(
  id: UserId,
  servers: LinkedServer[],
  apiFor: (server: ServerUrl) => UserServerApi,
): UserContextValue {
  const never = () => Promise.reject(new Error("not used here"));
  const store: LinkedServersStore = {
    servers,
    licensed: undefined,
    apiFor,
    syncNow: never,
    refreshServerUser: never,
    linkServer: never,
    logIn: never,
    logOut: never,
    unlinkServer: never,
    approveDevice: never,
    declineDevice: never,
  };
  return {
    user: {
      id,
      name: "Ada",
      device_id: fixedId(DeviceId, "tablet"),
      has_short_password: false,
      created_at: 1,
      last_used_at: 1,
    },
    doc: new Y.Doc(),
    account: undefined,
    deviceOnAccount: true,
    syncFailures: [],
    dismissSyncFailure: () => {},
    rename: never,
    setShortPassword: never,
    switchUser: () => {},
    servers: store,
  };
}
