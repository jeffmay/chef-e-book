import type { ContactKind } from "@recipe-book/shared";
import { Companion, Username } from "@recipe-book/shared";
import { type } from "arktype";
import { type AdminRequest, type AdminResponse, adminRouter, type AdminRouter } from "../http.ts";
import { recordAudit } from "../../audit/auditLog.ts";
import { normalizeContact, serverUsersWithContact } from "../../contacts/contacts.ts";
import {
  assignLicense,
  endLicense,
  getGroupLicense,
  groupLicenses,
  isActiveLicense,
} from "../../licenses/groupLicenses.ts";
import { getLicenseKind, listLicenseKinds } from "../../licenses/licenseKinds.ts";
import { can, canAddGroupMember } from "../../permissions/permissions.ts";
import {
  addGroupMember,
  createGroup,
  getGroup,
  type GroupRow,
  groupMembers,
  GroupName,
  listGroups,
  removeGroupMember,
} from "../../serverUsers/groups.ts";
import {
  findServerUserByUsername,
  getServerUser,
  type ServerUser,
} from "../../serverUsers/serverUserRepository.ts";
import type { Queryable } from "../../db/db.ts";
import { GroupId, GroupLicenseId, LicenseKindId, ServerUserId } from "../../types/ids.ts";
import {
  type AdminAppDependencies,
  adminOf,
  allowChange,
  csrfField,
  readForm,
} from "../adminRequest.ts";
import { html } from "../html.ts";
import { errorPage, page } from "../layout.ts";
import {
  formatTime,
  loadGrantee,
  notFound,
  refused,
  serverUserTarget,
  sessionOf,
} from "./common.ts";

const NewGroupForm = Companion("NewGroupForm", type({ name: "string", "join?": "string" }));
const AddMemberForm = Companion("AddMemberForm", type({ username: "string" }));
const RemoveMemberForm = Companion("RemoveMemberForm", type({ server_user_id: ServerUserId.type }));
const AssignLicenseForm = Companion(
  "AssignLicenseForm",
  type({
    license_kind_id: LicenseKindId.type,
    /** `yyyy-mm-dd`: the license ends at the start of that day (UTC). Blank: until ended. */
    ends_on: type("string.trim").to(/^(\d{4}-\d{2}-\d{2})?$/),
  }),
);
const EndLicenseForm = Companion("EndLicenseForm", type({ license_id: GroupLicenseId.type }));

/**
 * The server user a member field names: a username, or a verified email address (has `@`) or
 * phone number (starts with `+`) that exactly one server user has.
 */
async function findMember(q: Queryable, text: string): Promise<ServerUser | undefined> {
  const value = text.trim();
  const kind: ContactKind | undefined = value.includes("@")
    ? "email"
    : value.startsWith("+")
      ? "phone"
      : undefined;
  if (kind === undefined) {
    const username = Username.type(value);
    return username instanceof type.errors
      ? undefined
      : await findServerUserByUsername(q, username);
  }
  const normalized = normalizeContact(kind, value);
  if (typeof normalized !== "string") return undefined;
  const owners = await serverUsersWithContact(q, kind, normalized);
  const [only] = owners;
  return owners.length === 1 && only !== undefined ? await getServerUser(q, only) : undefined;
}

/** `/groups`: server users who share licenses and AI usage, such as a family. */
export function createGroupPagesRouter(deps: AdminAppDependencies): AdminRouter {
  const router = adminRouter();
  const now = deps.now ?? Date.now;

  async function loadGroup(req: AdminRequest, res: AdminResponse): Promise<GroupRow | undefined> {
    const id = GroupId.type(req.params["id"]);
    const group = id instanceof type.errors ? undefined : await getGroup(deps.db, id);
    if (
      group === undefined ||
      !can(adminOf(req).grants, "view_identity", { kind: "group", id: group.id })
    ) {
      notFound(res, "Group", "There is no such group.");
      return undefined;
    }
    return group;
  }

  router.get("/groups", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    const groups = (await listGroups(deps.db)).filter((group) =>
      can(context.grants, "view_identity", { kind: "group", id: group.id }),
    );
    res.send(
      page(
        { title: "Groups", session: sessionOf(context), current: "groups" },
        html`<p>Server users who share licenses and AI usage, such as a family.</p>
          <table class="admin-table">
            <thead>
              <tr>
                <th>Group</th>
                <th>Id</th>
                <th>Members</th>
                <th>Made (UTC)</th>
              </tr>
            </thead>
            <tbody>
              ${groups.map(
                (group) =>
                  html`<tr>
                    <td><a href="/groups/${group.id}">${group.name}</a></td>
                    <td class="admin-code">${group.id}</td>
                    <td>${group.member_count}</td>
                    <td>${formatTime(group.created_at)}</td>
                  </tr>`,
              )}
            </tbody>
          </table>
          ${groups.length === 0 ? html`<p>No groups yet.</p>` : ""}
          ${
            can(context.grants, "create_groups", { kind: "global" })
              ? html`<section class="admin-section">
                  <h2>New group</h2>
                  <form class="admin-form" method="post" action="/groups">
                    ${csrfField(context)}
                    <div class="admin-form__field">
                      <label for="new-group-name" class="field-required">Name</label>
                      <input id="new-group-name" name="name" maxlength="64" required />
                    </div>
                    <div>
                      <input type="checkbox" id="new-group-join" name="join" value="yes" checked />
                      <label for="new-group-join" class="admin-inline-label">Join it</label>
                    </div>
                    <div><button type="submit">Make</button></div>
                  </form>
                </section>`
              : ""
          }`,
      ),
    );
  });

  router.post("/groups", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, NewGroupForm);
    if (form === undefined) return;
    if (!can(context.grants, "create_groups", { kind: "global" })) {
      return refused(res, "New group", "You cannot make groups.");
    }
    const name = GroupName.type(form.name);
    if (name instanceof type.errors) {
      res.status(400).send(errorPage("New group", "A group needs a name of up to 64 characters."));
      return;
    }
    const at = now();
    const group = await deps.db.transaction(async (tx) => {
      const made = await createGroup(tx, name, context.user.id, at);
      if (made === undefined) return undefined;
      if (form.join === "yes")
        await addGroupMember(tx, made.id, context.user.id, context.user.id, at);
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "group_created",
          target_kind: "group",
          target_id: made.id,
          detail: { name },
        },
        at,
      );
      return made;
    });
    if (group === undefined) {
      res.status(409).send(errorPage("New group", "There is already a group with that name."));
      return;
    }
    res.redirect(303, `/groups/${group.id}`);
  });

  router.get("/groups/:id", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    const group = await loadGroup(req, res);
    if (group === undefined) return;
    const members = await groupMembers(deps.db, group.id);
    const canManage = can(context.grants, "manage_group_members", { kind: "group", id: group.id });
    const canLicense = can(context.grants, "assign_license", { kind: "group", id: group.id });
    const licenses = await groupLicenses(deps.db, group.id);
    const kinds = canLicense ? await listLicenseKinds(deps.db) : [];
    const at = now();
    res.send(
      page(
        { title: group.name, session: sessionOf(context), current: "groups" },
        html`<p>
            Group <span class="admin-code">${group.id}</span>, made ${formatTime(group.created_at)}
            UTC.
          </p>
          <section class="admin-section">
            <h2>Members</h2>
            <table class="admin-table">
              <thead>
                <tr>
                  <th>Server user</th>
                  <th>Added (UTC)</th>
                  <th>By</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${members.map(
                  (member) =>
                    html`<tr>
                      <td>
                        ${
                          can(
                            context.grants,
                            "view_identity",
                            serverUserTarget(context, member.server_user_id),
                          )
                            ? html`<a href="/server-users/${member.server_user_id}"
                                >${member.username}</a
                              >`
                            : member.username
                        }
                      </td>
                      <td>${formatTime(member.added_at)}</td>
                      <td>${member.added_by_username ?? "—"}</td>
                      <td>
                        ${
                          canManage
                            ? html`<form
                                class="admin-inline-form"
                                method="post"
                                action="/groups/${group.id}/remove-member"
                              >
                                ${csrfField(context)}
                                <input
                                  type="hidden"
                                  name="server_user_id"
                                  value="${member.server_user_id}"
                                />
                                <button
                                  type="submit"
                                  aria-label="Take ${member.username} out of ${group.name}"
                                >
                                  ✕
                                </button>
                              </form>`
                            : ""
                        }
                      </td>
                    </tr>`,
                )}
              </tbody>
            </table>
            ${members.length === 0 ? html`<p>No members.</p>` : ""}
            ${
              canManage
                ? html`<form
                    class="admin-form"
                    method="post"
                    action="/groups/${group.id}/add-member"
                  >
                    ${csrfField(context)}
                    <div class="admin-form__field">
                      <label for="add-member-username" class="field-required"
                        >Server user's username, or their verified email or phone</label
                      >
                      <input id="add-member-username" name="username" required />
                    </div>
                    <div><button type="submit">Add</button></div>
                  </form>`
                : ""
            }
          </section>
          <section class="admin-section">
            <h2>Licenses</h2>
            <p>Every member of a group with a running license can use Server AI.</p>
            <table class="admin-table">
              <thead>
                <tr>
                  <th>License</th>
                  <th>From (UTC)</th>
                  <th>Until (UTC)</th>
                  <th>Given by</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${licenses.map((license) => {
                  const running = isActiveLicense(license, at);
                  return html`<tr>
                    <td>
                      ${license.kind_name}
                      ${running ? html`<span class="admin-tag admin-tag--solid">running</span>` : ""}
                      ${license.request_id === null ? "" : html`<span class="admin-tag">asked for</span>`}
                    </td>
                    <td>${formatTime(license.starts_at)}</td>
                    <td>
                      ${license.ends_at === null ? "until ended" : formatTime(license.ends_at)}
                    </td>
                    <td>${license.granted_by_username ?? "—"}</td>
                    <td>
                      ${
                        canLicense && running
                          ? html`<form
                              class="admin-inline-form"
                              method="post"
                              action="/groups/${group.id}/end-license"
                            >
                              ${csrfField(context)}
                              <input type="hidden" name="license_id" value="${license.id}" />
                              <button
                                type="submit"
                                aria-label="End the ${license.kind_name} license now"
                              >
                                ✕
                              </button>
                            </form>`
                          : ""
                      }
                    </td>
                  </tr>`;
                })}
              </tbody>
            </table>
            ${licenses.length === 0 ? html`<p>No licenses.</p>` : ""}
            ${
              canLicense && kinds.length > 0
                ? html`<form
                    class="admin-form"
                    method="post"
                    action="/groups/${group.id}/assign-license"
                  >
                    ${csrfField(context)}
                    <div class="admin-form__field">
                      <label for="assign-license-kind" class="field-required">License</label>
                      <select id="assign-license-kind" name="license_kind_id" required>
                        ${kinds.map((kind) => html`<option value="${kind.id}">${kind.name}</option>`)}
                      </select>
                    </div>
                    <div class="admin-form__field">
                      <label for="assign-license-ends">Ends on (blank: until ended)</label>
                      <input id="assign-license-ends" name="ends_on" type="date" />
                    </div>
                    <div><button type="submit">Give</button></div>
                  </form>`
                : ""
            }
          </section>`,
      ),
    );
  });

  router.post("/groups/:id/assign-license", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, AssignLicenseForm);
    if (form === undefined) return;
    const group = await loadGroup(req, res);
    if (group === undefined) return;
    if (!can(context.grants, "assign_license", { kind: "group", id: group.id })) {
      return refused(res, "Give a license", "You cannot give this group a license.");
    }
    const kind = await getLicenseKind(deps.db, form.license_kind_id);
    if (kind === undefined || kind.retired_at !== null) {
      res.status(400).send(errorPage("Give a license", "There is no such license kind."));
      return;
    }
    const at = now();
    const endsAt = form.ends_on === "" ? undefined : Date.parse(`${form.ends_on}T00:00:00Z`);
    if (endsAt !== undefined && (Number.isNaN(endsAt) || endsAt <= at)) {
      res.status(400).send(errorPage("Give a license", "A license must end after today."));
      return;
    }
    await deps.db.transaction(async (tx) => {
      const id = await assignLicense(tx, {
        group_id: group.id,
        license_kind_id: kind.id,
        starts_at: at,
        ends_at: endsAt,
        granted_by: context.user.id,
      });
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "license_assigned",
          target_kind: "group",
          target_id: group.id,
          detail: { license_id: id, kind: kind.name, ends_at: endsAt ?? null },
        },
        at,
      );
    });
    res.redirect(303, `/groups/${group.id}`);
  });

  router.post("/groups/:id/end-license", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, EndLicenseForm);
    if (form === undefined) return;
    const group = await loadGroup(req, res);
    if (group === undefined) return;
    if (!can(context.grants, "assign_license", { kind: "group", id: group.id })) {
      return refused(res, "End a license", "You cannot change this group's licenses.");
    }
    const license = await getGroupLicense(deps.db, form.license_id);
    if (license === undefined || license.group_id !== group.id) {
      return notFound(res, "End a license", "This group has no such license.");
    }
    const at = now();
    await deps.db.transaction(async (tx) => {
      if (!(await endLicense(tx, license.id, at))) return;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "license_ended",
          target_kind: "group",
          target_id: group.id,
          detail: { license_id: license.id, kind: license.kind_name },
        },
        at,
      );
    });
    res.redirect(303, `/groups/${group.id}`);
  });

  router.post("/groups/:id/add-member", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, AddMemberForm);
    if (form === undefined) return;
    const group = await loadGroup(req, res);
    if (group === undefined) return;
    const member = await findMember(deps.db, form.username);
    // One answer for "no such user" and "not yours to add", so the form never tells which exist
    if (
      member === undefined ||
      !canAddGroupMember(context.grants, group.id, await loadGrantee(deps.db, context, member))
    ) {
      return refused(res, "Add member", "You cannot add that server user to this group.");
    }
    const at = now();
    await deps.db.transaction(async (tx) => {
      await addGroupMember(tx, group.id, member.id, context.user.id, at);
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "group_member_added",
          target_kind: "group",
          target_id: group.id,
          detail: { server_user_id: member.id },
        },
        at,
      );
    });
    res.redirect(303, `/groups/${group.id}`);
  });

  router.post("/groups/:id/remove-member", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, RemoveMemberForm);
    if (form === undefined) return;
    const group = await loadGroup(req, res);
    if (group === undefined) return;
    if (!can(context.grants, "manage_group_members", { kind: "group", id: group.id })) {
      return refused(res, "Remove member", "You cannot change this group's members.");
    }
    await deps.db.transaction(async (tx) => {
      if (!(await removeGroupMember(tx, group.id, form.server_user_id))) return;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "group_member_removed",
          target_kind: "group",
          target_id: group.id,
          detail: { server_user_id: form.server_user_id },
        },
        now(),
      );
    });
    res.redirect(303, `/groups/${group.id}`);
  });

  return router;
}
