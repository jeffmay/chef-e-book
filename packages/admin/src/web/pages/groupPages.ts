import { Companion, Username } from "@recipe-book/shared";
import { type } from "arktype";
import { type Request, type Response, Router } from "express";
import { recordAudit } from "../../audit/auditLog.ts";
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
import { findServerUserByUsername, listGrants } from "../../serverUsers/serverUserRepository.ts";
import { GroupId, ServerUserId } from "../../types/ids.ts";
import {
  type AdminAppDependencies,
  adminOf,
  allowChange,
  csrfField,
  readForm,
} from "../adminRequest.ts";
import { html } from "../html.ts";
import { errorPage, page } from "../layout.ts";
import { formatTime, granteeOf, notFound, refused, serverUserTarget, sessionOf } from "./common.ts";

const NewGroupForm = Companion("NewGroupForm", type({ name: "string", "join?": "string" }));
const AddMemberForm = Companion("AddMemberForm", type({ username: "string" }));
const RemoveMemberForm = Companion("RemoveMemberForm", type({ server_user_id: ServerUserId.type }));

/** `/groups`: server users who share licenses and AI usage, such as a family. */
export function createGroupPagesRouter(deps: AdminAppDependencies): Router {
  const router = Router();
  const now = deps.now ?? Date.now;

  async function loadGroup(
    req: Request<{ id: string }>,
    res: Response,
  ): Promise<GroupRow | undefined> {
    const id = GroupId.type(req.params.id);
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

  router.get("/groups", async (req: Request, res: Response) => {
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

  router.post("/groups", async (req: Request, res: Response) => {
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

  router.get("/groups/:id", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    const group = await loadGroup(req, res);
    if (group === undefined) return;
    const members = await groupMembers(deps.db, group.id);
    const canManage = can(context.grants, "manage_group_members", { kind: "group", id: group.id });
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
                        >Server user's username</label
                      >
                      <input id="add-member-username" name="username" required />
                    </div>
                    <div><button type="submit">Add</button></div>
                  </form>`
                : ""
            }
          </section>`,
      ),
    );
  });

  router.post("/groups/:id/add-member", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, AddMemberForm);
    if (form === undefined) return;
    const group = await loadGroup(req, res);
    if (group === undefined) return;
    const username = Username.type(form.username);
    const member =
      username instanceof type.errors
        ? undefined
        : await findServerUserByUsername(deps.db, username);
    // One answer for "no such user" and "not yours to add", so the form never tells which exist
    if (
      member === undefined ||
      !canAddGroupMember(
        context.grants,
        group.id,
        granteeOf(context, member, await listGrants(deps.db, member.id)),
      )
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

  router.post("/groups/:id/remove-member", async (req: Request<{ id: string }>, res: Response) => {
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
