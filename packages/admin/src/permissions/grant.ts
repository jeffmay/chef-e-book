import { Companion, EnumCompanion } from "@recipe-book/shared";
import { type } from "arktype";
import { GroupId, ServerUserId } from "../types/ids.ts";

/** What a grant allows, from least to most. Each role includes every role before it. */
export const AdminRole = EnumCompanion("AdminRole", [
  "monitor",
  "maintainer",
  "manager",
  "owner",
] as const);
export type AdminRole = typeof AdminRole.type.infer;

const RANK = {
  monitor: 0,
  maintainer: 1,
  manager: 2,
  owner: 3,
} as const satisfies Readonly<Record<AdminRole, number>>;

/** Whether `role` includes everything `required` allows. */
export function roleAtLeast(role: AdminRole | undefined, required: AdminRole): boolean {
  return role !== undefined && RANK[role] >= RANK[required];
}

/** The greater of two roles, where `undefined` is no role. */
export function maxRole(a: AdminRole | undefined, b: AdminRole | undefined): AdminRole | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return RANK[a] >= RANK[b] ? a : b;
}

/**
 * What a grant reaches (its "allowance"): everything (`*`), one group and its members, or one
 * server user.
 */
export const GrantScope = Companion(
  "GrantScope",
  type({ kind: "'global'" })
    .or({ kind: "'group'", id: GroupId.type })
    .or({ kind: "'server_user'", id: ServerUserId.type }),
);
export type GrantScope = typeof GrantScope.type.infer;

/** A role over a scope, written `role/*`, `role/group:<id>` or `role/server_user:<id>`. */
export const Grant = Companion("Grant", type({ role: AdminRole.type, scope: GrantScope.type }));
export type Grant = typeof Grant.type.infer;

const GRANT_TEXT = /^([a-z]+)\/(?:(\*)|(group|server_user):([A-Za-z0-9_-]+))$/;

/** Reads a grant in its written form; `undefined` when it is not one. */
export function parseGrant(text: string): Grant | undefined {
  const match = GRANT_TEXT.exec(text.trim());
  if (match === null) return undefined;
  const [, role, star, kind, id] = match;
  const scope = star !== undefined ? { kind: "global" } : { kind, id };
  const grant = Grant.type({ role, scope });
  return grant instanceof type.errors ? undefined : grant;
}

export function formatScope(scope: GrantScope): string {
  return scope.kind === "global" ? "*" : `${scope.kind}:${scope.id}`;
}

export function formatGrant(grant: Grant): string {
  return `${grant.role}/${formatScope(grant.scope)}`;
}
