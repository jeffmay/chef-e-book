import { type } from "arktype";
import { LicenseSummary } from "../licenses/licenseWire.ts";
import { Companion } from "../types/companion.ts";

/**
 * The server user a book user is linked to on a server: the per-server account that holds their
 * groups, roles and licenses. A book user has at most one per server. `licensed` says whether
 * Server AI is open to them; `licenses` are the licenses running now.
 */
export const ServerUserSummary = Companion(
  "ServerUserSummary",
  type({
    id: "string > 0",
    username: "string > 0",
    licensed: "boolean",
    licenses: LicenseSummary.type.array(),
  }),
);
export type ServerUserSummary = typeof ServerUserSummary.type.infer;

/** `GET /server-user`: the caller's server user, or `null` when they are not linked. */
export const ServerUserResponse = Companion(
  "ServerUserResponse",
  type({ server_user: ServerUserSummary.type.or(type.null) }),
);
export type ServerUserResponse = typeof ServerUserResponse.type.infer;

/** `POST /server-user/link-codes`: a one-time code another book user enters to link. */
export const LinkCodeResponse = Companion(
  "LinkCodeResponse",
  type({ code: "string > 0", expires_at: "number.epoch" }),
);
export type LinkCodeResponse = typeof LinkCodeResponse.type.infer;

/** `POST /server-user/link`: spends a link code. */
export const LinkRequest = Companion("LinkRequest", type({ code: "0 < string <= 32" }));
export type LinkRequest = typeof LinkRequest.type.infer;
