import { fixedId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { GroupId, ServerUserId } from "../../types/ids.ts";
import { type Grant, parseGrant } from "../grant.ts";
import {
  can,
  canChangeServerUser,
  canCreateAdmins,
  canAddGroupMember,
  canGrant,
  canManageAdmin,
  canRemoveServerUser,
  type Grantee,
  type PermissionTarget,
  roleOn,
} from "../permissions.ts";

const FAMILY = fixedId(GroupId, "family");
const OTHERS = fixedId(GroupId, "others");
const ALICE = fixedId(ServerUserId, "alice");
const BOB = fixedId(ServerUserId, "bob");
const CAROL = fixedId(ServerUserId, "carol");

/** Alice and Bob are in the family; Carol is in another group. */
const MEMBERSHIP = {
  [ALICE]: [FAMILY],
  [BOB]: [FAMILY],
  [CAROL]: [OTHERS],
} as const satisfies Readonly<Record<string, GroupId[]>>;
const groupsOf = (id: ServerUserId) => MEMBERSHIP[id] ?? [];

function grants(...texts: string[]): Grant[] {
  return texts.map((text) => {
    const grant = parseGrant(text);
    if (grant === undefined) throw new Error(`${text} is not a grant`);
    return grant;
  });
}

function user(id: ServerUserId): PermissionTarget {
  return { kind: "server_user", id, group_ids: groupsOf(id) };
}

function grantee(id: ServerUserId, held: Grant[] = [], isBootstrap = false): Grantee {
  return { id, group_ids: groupsOf(id), grants: held, is_bootstrap: isBootstrap };
}

describe("roleOn", () => {
  it("keeps the AI workers to maintainers (to see) and owners (to change), on `*` only", () => {
    const global = { kind: "global" } as const;
    expect(can(grants("monitor/*"), "view_workers", global)).toBe(false);
    expect(can(grants("maintainer/*"), "view_workers", global)).toBe(true);
    expect(can(grants("maintainer/*"), "manage_workers", global)).toBe(false);
    expect(can(grants("manager/*"), "manage_workers", global)).toBe(false);
    expect(can(grants("owner/*"), "manage_workers", global)).toBe(true);
    // A group's owner owns no part of the infrastructure
    expect(can(grants(`owner/group:${FAMILY}`), "manage_workers", global)).toBe(false);
  });

  it("gives monitor/* read access to every user, group and job", () => {
    const held = grants("monitor/*");

    expect(roleOn(held, user(CAROL))).toBe("monitor");
    expect(roleOn(held, { kind: "group", id: OTHERS })).toBe("monitor");
    expect(roleOn(held, { kind: "job", group_id: FAMILY })).toBe("monitor");
    expect(roleOn(held, { kind: "book_user" })).toBe("monitor");
    expect(can(held, "view_identity", user(CAROL))).toBe(true);
    expect(can(held, "control_job", { kind: "job", group_id: FAMILY })).toBe(false);
  });

  it("unions overlapping grants to the widest scope", () => {
    // maintainer for everything, and owner of the family
    const held = grants("maintainer/*", "owner/group:------family");

    expect(roleOn(held, user(ALICE))).toBe("owner");
    expect(roleOn(held, { kind: "group", id: FAMILY })).toBe("owner");
    expect(roleOn(held, user(CAROL))).toBe("maintainer");
    expect(roleOn(held, { kind: "global" })).toBe("maintainer");
  });

  it("reaches a group's members, but not other groups", () => {
    const held = grants("manager/group:------family");

    expect(roleOn(held, user(BOB))).toBe("manager");
    expect(roleOn(held, user(CAROL))).toBeUndefined();
    expect(roleOn(held, { kind: "group", id: OTHERS })).toBeUndefined();
    expect(roleOn(held, { kind: "global" })).toBeUndefined();
  });

  it("reaches a book user through its linked server user, and an unlinked one only through *", () => {
    const held = grants("manager/server_user:-------alice");

    expect(
      roleOn(held, { kind: "book_user", server_user: { id: ALICE, group_ids: [FAMILY] } }),
    ).toBe("manager");
    expect(roleOn(held, { kind: "book_user" })).toBeUndefined();
    expect(roleOn(grants("monitor/*"), { kind: "book_user" })).toBe("monitor");
  });

  it("reaches a job through the group billed or the server user who started it", () => {
    const viaGroup = grants("maintainer/group:------family");
    const viaUser = grants("maintainer/server_user:---------bob");

    expect(roleOn(viaGroup, { kind: "job", group_id: FAMILY })).toBe("maintainer");
    expect(
      roleOn(viaUser, { kind: "job", server_user: { id: BOB, group_ids: [] }, group_id: OTHERS }),
    ).toBe("maintainer");
    expect(roleOn(viaUser, { kind: "job", group_id: FAMILY })).toBeUndefined();
  });

  it("lets only global managers edit license kinds", () => {
    expect(can(grants("manager/*"), "edit_license_kinds", { kind: "global" })).toBe(true);
    expect(can(grants("owner/group:------family"), "edit_license_kinds", { kind: "global" })).toBe(
      false,
    );
    expect(can(grants("maintainer/*"), "edit_license_kinds", { kind: "global" })).toBe(false);
  });
});

describe("canAddGroupMember", () => {
  const DAVE = fixedId(ServerUserId, "dave");

  it("lets a group's manager add a newcomer, or someone they already manage", () => {
    const familyManager = grants("manager/group:------family");

    expect(canAddGroupMember(familyManager, FAMILY, grantee(DAVE))).toBe(true);
    expect(canAddGroupMember(familyManager, FAMILY, grantee(BOB))).toBe(true);
  });

  it("refuses someone in another group, an admin, or the bootstrap admin", () => {
    const familyManager = grants("manager/group:------family");

    expect(canAddGroupMember(familyManager, FAMILY, grantee(CAROL))).toBe(false);
    expect(canAddGroupMember(familyManager, FAMILY, grantee(DAVE, grants("monitor/*")))).toBe(
      false,
    );
    expect(canAddGroupMember(grants("owner/*"), FAMILY, grantee(DAVE, [], true))).toBe(false);
  });

  it("needs manager on the group itself", () => {
    expect(canAddGroupMember(grants("maintainer/*"), FAMILY, grantee(DAVE))).toBe(false);
    expect(canAddGroupMember(grants("manager/group:------others"), FAMILY, grantee(DAVE))).toBe(
      false,
    );
    expect(canAddGroupMember(grants("manager/*"), FAMILY, grantee(CAROL))).toBe(true);
  });
});

describe("canManageAdmin", () => {
  it("lets an owner of a group manage its members, and nobody else", () => {
    const familyOwner = grants("owner/group:------family");

    expect(canManageAdmin(familyOwner, grantee(BOB, grants("monitor/*")), groupsOf)).toBe(true);
    expect(canManageAdmin(familyOwner, grantee(CAROL), groupsOf)).toBe(false);
  });

  it("needs ownership through * or a group, never server_user:", () => {
    expect(canManageAdmin(grants(`owner/server_user:${BOB}`), grantee(BOB), groupsOf)).toBe(false);
    expect(canManageAdmin(grants("manager/*"), grantee(BOB), groupsOf)).toBe(false);
  });

  it("needs ownership of every scope the target's owner grants reach, and refuses the bootstrap admin", () => {
    const familyOwner = grants("owner/group:------family");

    expect(canManageAdmin(familyOwner, grantee(BOB, grants("owner/*")), groupsOf)).toBe(false);
    expect(
      canManageAdmin(grants("owner/*"), grantee(ALICE, grants("owner/*"), true), groupsOf),
    ).toBe(false);
  });
});

describe("canGrant", () => {
  it("lets an owner of a group make admins within that group, up to owner of it", () => {
    const actor = grants("owner/group:------family");

    expect(canGrant(actor, grantee(BOB), grants("owner/group:------family")[0]!, groupsOf)).toBe(
      true,
    );
    expect(
      canGrant(actor, grantee(BOB), grants("monitor/server_user:-------alice")[0]!, groupsOf),
    ).toBe(true);
    expect(canGrant(actor, grantee(BOB), grants("owner/*")[0]!, groupsOf)).toBe(false);
    expect(canGrant(actor, grantee(BOB), grants("monitor/group:------others")[0]!, groupsOf)).toBe(
      false,
    );
    expect(
      canGrant(actor, grantee(CAROL), grants("monitor/group:------family")[0]!, groupsOf),
    ).toBe(false);
  });

  it("does not let an owner of one server user make admins", () => {
    const actor = grants("owner/server_user:-------alice");

    expect(canCreateAdmins(actor)).toBe(false);
    expect(
      canGrant(actor, grantee(ALICE), grants("monitor/server_user:-------alice")[0]!, groupsOf),
    ).toBe(false);
    // but it does have every other permission over that server user
    expect(
      can(actor, "remove_book_user", {
        kind: "book_user",
        server_user: { id: ALICE, group_ids: [] },
      }),
    ).toBe(true);
  });

  it("does not let a manager make admins", () => {
    const actor = grants("manager/*");

    expect(canCreateAdmins(actor)).toBe(false);
    expect(canGrant(actor, grantee(BOB), grants("monitor/*")[0]!, groupsOf)).toBe(false);
  });

  it("lets owner/* grant anything to anyone but the bootstrap admin", () => {
    const actor = grants("owner/*");

    expect(canGrant(actor, grantee(CAROL), grants("owner/*")[0]!, groupsOf)).toBe(true);
    expect(
      canGrant(actor, grantee(CAROL, grants("owner/*"), true), grants("monitor/*")[0]!, groupsOf),
    ).toBe(false);
  });
});

describe("changing and removing server users", () => {
  it("lets a manager remove a server user who is not an owner", () => {
    expect(canRemoveServerUser(grants("manager/*"), grantee(BOB), groupsOf)).toBe(true);
    expect(canRemoveServerUser(grants("manager/group:------family"), grantee(BOB), groupsOf)).toBe(
      true,
    );
    expect(
      canRemoveServerUser(grants("manager/group:------family"), grantee(CAROL), groupsOf),
    ).toBe(false);
    expect(canRemoveServerUser(grants("maintainer/*"), grantee(BOB), groupsOf)).toBe(false);
  });

  it("does not let a manager remove an owner", () => {
    const owner = grantee(BOB, grants("owner/group:------family"));

    expect(canRemoveServerUser(grants("manager/*"), owner, groupsOf)).toBe(false);
    expect(canRemoveServerUser(grants("owner/*"), owner, groupsOf)).toBe(true);
  });

  it("does not let an owner of a group undo an owner of everything", () => {
    const globalOwner = grantee(BOB, grants("owner/*"));
    const actor = grants("owner/group:------family");

    expect(canChangeServerUser(actor, globalOwner, groupsOf)).toBe(false);
    expect(canRemoveServerUser(actor, globalOwner, groupsOf)).toBe(false);
    expect(canChangeServerUser(grants("owner/*"), globalOwner, groupsOf)).toBe(true);
  });

  it("never lets anyone change the bootstrap admin from the console", () => {
    const bootstrap = grantee(ALICE, grants("owner/*"), true);

    expect(canChangeServerUser(grants("owner/*"), bootstrap, groupsOf)).toBe(false);
    expect(canRemoveServerUser(grants("owner/*"), bootstrap, groupsOf)).toBe(false);
  });
});
