import { IdCompanion } from "@recipe-book/shared";

/** A server user: a per-server account in the admin database (see `docs/server-admin-plan.md`). */
export const ServerUserId = IdCompanion("ServerUserId", 12);
export type ServerUserId = typeof ServerUserId.type.infer;

/** A group of server users who share licenses and AI usage (a family). */
export const GroupId = IdCompanion("GroupId", 12);
export type GroupId = typeof GroupId.type.infer;

/** One role a server user holds over one scope. */
export const GrantId = IdCompanion("GrantId", 12);
export type GrantId = typeof GrantId.type.infer;
