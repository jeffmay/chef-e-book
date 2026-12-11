import { type } from "arktype";
import { Companion } from "./companion.ts";
import { EnumCompanion } from "./enums.ts";
import { IdCompanion } from "./ids.ts";
import { UserId } from "./recipeBook.ts";

/**
 * What a user may do with a book on a server. `viewer` reads; `editor` also writes the book's
 * content; `owner` also approves access requests and changes roles.
 */
export const BookRole = EnumCompanion("BookRole", ["owner", "editor", "viewer"]);
export type BookRole = typeof BookRole.type.infer;

export const AccessRequestId = IdCompanion("AccessRequestId", 12);
export type AccessRequestId = typeof AccessRequestId.type.infer;

/** Whether `role` may change the book's content. */
export function roleCanWrite(role: BookRole): boolean {
  return role === "owner" || role === "editor";
}

/** Whether `role` may approve requests and change other members' roles. */
export function roleCanManage(role: BookRole): boolean {
  return role === "owner";
}

export const BookMember = Companion(
  "BookMember",
  type({
    role: BookRole.type,
    added_at: "number.epoch",
    /** The owner who approved the member; absent for the book's first owner. */
    "added_by?": UserId.type,
  }),
);
export type BookMember = typeof BookMember.type.infer;

/** A user asking for a role on a book. Any owner may approve it. */
export const AccessRequest = Companion(
  "AccessRequest",
  type({
    id: AccessRequestId.type,
    user_id: UserId.type,
    /** The requester's display name when they asked, for owners who do not know their id. */
    user_name: "string > 0",
    role: BookRole.type,
    requested_at: "number.epoch",
  }),
);
export type AccessRequest = typeof AccessRequest.type.infer;

/**
 * Who has which role on a book, and who is asking for one, on one server. The server's own copy is
 * authoritative; the copy mirrored into the book document is for display only.
 */
export const BookAccess = Companion(
  "BookAccess",
  type({
    members: type.Record("string", BookMember.type),
    requests: type.Record("string", AccessRequest.type),
    updated_at: "number.epoch",
  }),
);
export type BookAccess = typeof BookAccess.type.infer;
