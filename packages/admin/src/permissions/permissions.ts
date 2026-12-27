import type { ReadonlyDeep } from "type-fest";
import type { GroupId, ServerUserId } from "../types/ids.ts";
import { type AdminRole, type Grant, type GrantScope, maxRole, roleAtLeast } from "./grant.ts";

/** A server user as permissions see it: who it is and which groups it is in. */
export type ServerUserRef = { id: ServerUserId; group_ids: GroupId[] };

/**
 * Something a grant may reach. A book user and a job are reached through the server user (and, for
 * a job, the group billed) they belong to; an unlinked book user only through `*`.
 */
export type PermissionTarget =
  | { kind: "global" }
  | { kind: "group"; id: GroupId }
  | ({ kind: "server_user" } & ServerUserRef)
  | { kind: "book_user"; server_user?: ServerUserRef }
  | { kind: "job"; server_user?: ServerUserRef; group_id?: GroupId };

function coversServerUser(scope: ReadonlyDeep<GrantScope>, user: ReadonlyDeep<ServerUserRef>) {
  switch (scope.kind) {
    case "global":
      return true;
    case "group":
      return user.group_ids.includes(scope.id);
    case "server_user":
      return user.id === scope.id;
  }
}

/** Whether a grant over `scope` reaches `target`. */
export function scopeCovers(
  scope: ReadonlyDeep<GrantScope>,
  target: ReadonlyDeep<PermissionTarget>,
): boolean {
  if (scope.kind === "global") return true;
  switch (target.kind) {
    case "global":
      return false;
    case "group":
      return scope.kind === "group" && scope.id === target.id;
    case "server_user":
      return coversServerUser(scope, target);
    case "book_user":
      return target.server_user !== undefined && coversServerUser(scope, target.server_user);
    case "job":
      return (
        (scope.kind === "group" && scope.id === target.group_id) ||
        (target.server_user !== undefined && coversServerUser(scope, target.server_user))
      );
  }
}

/**
 * The role `grants` give over `target`: the highest role among the grants that reach it, so
 * overlapping grants union to their widest scope. `undefined` when none reaches it.
 */
export function roleOn(
  grants: ReadonlyDeep<Grant[]>,
  target: ReadonlyDeep<PermissionTarget>,
): AdminRole | undefined {
  let role: AdminRole | undefined;
  for (const grant of grants) {
    if (scopeCovers(grant.scope, target)) role = maxRole(role, grant.role);
  }
  return role;
}

/** The least role each console action needs on its target. */
export const ACTION_ROLES = {
  /** A username and id. */
  view_identity: "monitor",
  /** A book user's devices, passkeys, linked servers and book roles; a job's prompts. */
  view_details: "monitor",
  view_contacts: "manager",
  view_grants: "manager",
  /** Pause, resume or stop an AI job. */
  control_job: "maintainer",
  decline_device_request: "maintainer",
  delete_job_results: "manager",
  manage_group_members: "manager",
  assign_license: "manager",
  approve_license_request: "manager",
  link_book_user: "manager",
  /** Delete a book user's account, username and book roles on this server. */
  remove_book_user: "manager",
  /** Needs owner too when the server user holds an owner grant (`canChangeServerUser`). */
  remove_server_user: "manager",
  /** On the `global` target: license kinds belong to no group. */
  edit_license_kinds: "manager",
  /** On the `global` target: AI workers' names, models and health (never their secrets). */
  view_workers: "maintainer",
  /**
   * On the `global` target: add, change, disable or rotate the secret of an AI worker. A worker's
   * secret reads every job's prompts and answers, so this is owner.
   */
  manage_workers: "owner",
  /** On the `global` target: making groups. Their members are `manage_group_members`. */
  create_groups: "manager",
} as const satisfies Record<string, AdminRole>;
export type AdminAction = keyof typeof ACTION_ROLES;

/** Whether `grants` allow `action` on `target`. */
export function can(
  grants: ReadonlyDeep<Grant[]>,
  action: AdminAction,
  target: ReadonlyDeep<PermissionTarget>,
): boolean {
  return roleAtLeast(roleOn(grants, target), ACTION_ROLES[action]);
}

/** A scope as a target, so the scopes that reach it can be found. */
export function scopeTarget(
  scope: ReadonlyDeep<GrantScope>,
  groupsOf: (id: ServerUserId) => readonly GroupId[],
): PermissionTarget {
  switch (scope.kind) {
    case "global":
      return { kind: "global" };
    case "group":
      return { kind: "group", id: scope.id };
    case "server_user":
      return { kind: "server_user", id: scope.id, group_ids: [...groupsOf(scope.id)] };
  }
}

/**
 * Whether `grants` make their holder an owner over `target` in a way that lets them make admins:
 * through `owner/*` or `owner/group:<id>`. `owner/server_user:<id>` is owner of one account only.
 */
function adminOwnerOf(
  grants: ReadonlyDeep<Grant[]>,
  target: ReadonlyDeep<PermissionTarget>,
): boolean {
  return grants.some(
    (grant) =>
      grant.role === "owner" &&
      grant.scope.kind !== "server_user" &&
      scopeCovers(grant.scope, target),
  );
}

/** The server user a grant would be given to, or taken from. */
export type Grantee = ServerUserRef & {
  is_bootstrap: boolean;
  /** Every grant it holds now. */
  grants: Grant[];
};

/**
 * Whether an admin holding `actorGrants` may change `grantee`'s account: its grants, its links, its
 * removal. Nobody may change the bootstrap admin from the console. A grantee holding owner grants
 * may be changed only by someone who owns every scope those grants reach, so an owner of one group
 * can never undo an owner of everything.
 */
export function canChangeServerUser(
  actorGrants: ReadonlyDeep<Grant[]>,
  grantee: ReadonlyDeep<Grantee>,
  groupsOf: (id: ServerUserId) => readonly GroupId[],
): boolean {
  if (grantee.is_bootstrap) return false;
  return grantee.grants
    .filter((grant) => grant.role === "owner")
    .every((grant) => adminOwnerOf(actorGrants, scopeTarget(grant.scope, groupsOf)));
}

/**
 * Whether an admin holding `actorGrants` may give `grant` to `grantee`, or take it away. They must
 * own (through `*` or a group) both the grantee and the grant's whole scope, so a new admin's
 * allowance never exceeds theirs; and they must be allowed to change the grantee.
 */
export function canGrant(
  actorGrants: ReadonlyDeep<Grant[]>,
  grantee: ReadonlyDeep<Grantee>,
  grant: ReadonlyDeep<Grant>,
  groupsOf: (id: ServerUserId) => readonly GroupId[],
): boolean {
  return (
    canManageAdmin(actorGrants, grantee, groupsOf) &&
    adminOwnerOf(actorGrants, scopeTarget(grant.scope, groupsOf))
  );
}

/**
 * Whether an admin holding `actorGrants` may manage `grantee` as an admin (give it a setup link,
 * take its grants): they own it through `*` or one of its groups, and may change it.
 */
export function canManageAdmin(
  actorGrants: ReadonlyDeep<Grant[]>,
  grantee: ReadonlyDeep<Grantee>,
  groupsOf: (id: ServerUserId) => readonly GroupId[],
): boolean {
  return (
    adminOwnerOf(actorGrants, {
      kind: "server_user",
      id: grantee.id,
      group_ids: grantee.group_ids,
    }) && canChangeServerUser(actorGrants, grantee, groupsOf)
  );
}

/** Whether `grants` let their holder make admins at all (owner of `*` or of a group). */
export function canCreateAdmins(grants: ReadonlyDeep<Grant[]>): boolean {
  return grants.some((grant) => grant.role === "owner" && grant.scope.kind !== "server_user");
}

/**
 * Whether a server user removal is allowed: `remove_server_user` on it, and, when it holds owner
 * grants, ownership of every scope they reach.
 */
export function canRemoveServerUser(
  actorGrants: ReadonlyDeep<Grant[]>,
  target: ReadonlyDeep<Grantee>,
  groupsOf: (id: ServerUserId) => readonly GroupId[],
): boolean {
  return (
    can(actorGrants, "remove_server_user", {
      kind: "server_user",
      id: target.id,
      group_ids: target.group_ids,
    }) && canChangeServerUser(actorGrants, target, groupsOf)
  );
}

/**
 * Whether an admin may add `member` to `groupId`. Adding someone to a group hands the group's
 * admins power over them, so besides `manage_group_members` on the group the actor must already
 * manage the member, unless the member is in no group and holds no role (a newcomer).
 */
export function canAddGroupMember(
  actorGrants: ReadonlyDeep<Grant[]>,
  groupId: GroupId,
  member: ReadonlyDeep<Grantee>,
): boolean {
  if (
    member.is_bootstrap ||
    !can(actorGrants, "manage_group_members", { kind: "group", id: groupId })
  )
    return false;
  const newcomer = member.group_ids.length === 0 && member.grants.length === 0;
  return (
    newcomer ||
    can(actorGrants, "manage_group_members", {
      kind: "server_user",
      id: member.id,
      group_ids: member.group_ids,
    })
  );
}
