import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { type Request, type Response, Router } from "express";
import { recordAudit } from "../../audit/auditLog.ts";
import { listBookUsers } from "../../bookUsers/bookUserRepository.ts";
import { listContacts } from "../../contacts/contacts.ts";
import { activeLicensesOf } from "../../licenses/groupLicenses.ts";
import { listLicenseRequests } from "../../licenses/licenseRequests.ts";
import { createLinkCode, formatLinkCode, LINK_CODE_TTL_MS } from "../../bookUsers/linkCodes.ts";
import { formatGrant } from "../../permissions/grant.ts";
import { can, canAddGroupMember, canRemoveServerUser } from "../../permissions/permissions.ts";
import { hasConsoleCredentials, loadGroupNames } from "../../serverUsers/admins.ts";
import {
  addGroupMember,
  getGroup,
  listGroups,
  removeGroupMember,
} from "../../serverUsers/groups.ts";
import {
  deleteServerUser,
  getServerUser,
  listGrants,
  listServerUsers,
  type ServerUser,
} from "../../serverUsers/serverUserRepository.ts";
import { GroupId, ServerUserId } from "../../types/ids.ts";
import {
  type AdminAppDependencies,
  adminOf,
  allowChange,
  csrfField,
  readForm,
} from "../adminRequest.ts";
import { html } from "../html.ts";
import { page } from "../layout.ts";
import { filterForm } from "./bookUserPages.ts";
import {
  confirmBox,
  formatTime,
  granteeOf,
  loadGrantee,
  notFound,
  queryText,
  refused,
  serverUserTarget,
  sessionOf,
} from "./common.ts";

const GroupForm = Companion("GroupForm", type({ group_id: GroupId.type }));
const ConfirmForm = Companion("ConfirmForm", type({ confirm: "'yes'" }));

/** `/server-users`: this server's own accounts, which hold roles, groups and licenses. */
export function createServerUserPagesRouter(deps: AdminAppDependencies): Router {
  const router = Router();
  const now = deps.now ?? Date.now;

  async function loadUser(
    req: Request<{ id: string }>,
    res: Response,
  ): Promise<ServerUser | undefined> {
    const id = ServerUserId.type(req.params.id);
    const user = id instanceof type.errors ? undefined : await getServerUser(deps.db, id);
    if (
      user === undefined ||
      !can(adminOf(req).grants, "view_identity", serverUserTarget(adminOf(req), user.id))
    ) {
      notFound(res, "Server user", "There is no such server user.");
      return undefined;
    }
    return user;
  }

  router.get("/server-users", async (req: Request, res: Response) => {
    const context = adminOf(req);
    const text = queryText(req, "q");
    const group = GroupId.type(queryText(req, "group"));
    const groupId = group instanceof type.errors ? undefined : group;
    const [groups, groupNames] = await Promise.all([listGroups(deps.db), loadGroupNames(deps.db)]);
    const users = (await listServerUsers(deps.db, { text, group_id: groupId })).filter((user) =>
      can(context.grants, "view_identity", serverUserTarget(context, user.id)),
    );
    res.send(
      page(
        { title: "Server users", session: sessionOf(context), current: "server_users" },
        html`<p>
            This server's own accounts. Book users link to one to share its groups, roles and
            licenses.
          </p>
          ${filterForm(
            "/server-users",
            text,
            groups.filter((g) => can(context.grants, "view_identity", { kind: "group", id: g.id })),
            groupId,
          )}
          <table class="admin-table">
            <thead>
              <tr>
                <th>Username</th>
                <th>Id</th>
                <th>Groups</th>
              </tr>
            </thead>
            <tbody>
              ${users.map(
                (user) =>
                  html`<tr>
                    <td><a href="/server-users/${user.id}">${user.username}</a></td>
                    <td class="admin-code">${user.id}</td>
                    <td>
                      ${context
                        .groupsOf(user.id)
                        .map(
                          (id) => html`<span class="admin-tag">${groupNames.get(id) ?? id}</span>`,
                        )}
                    </td>
                  </tr>`,
              )}
            </tbody>
          </table>
          ${users.length === 0 ? html`<p>No server users match.</p>` : ""}`,
      ),
    );
  });

  router.get("/server-users/:id", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    const user = await loadUser(req, res);
    if (user === undefined) return;
    const target = serverUserTarget(context, user.id);
    const grants = await listGrants(deps.db, user.id);
    const grantee = granteeOf(context, user, grants);
    const showContacts = can(context.grants, "view_contacts", target);
    const [bookUsers, groups, licenses, requests, contacts] = await Promise.all([
      listBookUsers(deps.db, { server_user_id: user.id }),
      listGroups(deps.db),
      activeLicensesOf(deps.db, user.id, (deps.now ?? Date.now)()),
      listLicenseRequests(deps.db, { server_user_id: user.id, limit: 10 }),
      showContacts ? listContacts(deps.db, user.id) : Promise.resolve([]),
    ]);
    const memberOf = new Set(context.groupsOf(user.id));
    const joinable = groups.filter(
      (group) => !memberOf.has(group.id) && canAddGroupMember(context.grants, group.id, grantee),
    );
    const canManageMembers = (groupId: GroupId) =>
      can(context.grants, "manage_group_members", { kind: "group", id: groupId });

    res.send(
      page(
        { title: user.username, session: sessionOf(context), current: "server_users" },
        html`<p>
            Server user <span class="admin-code">${user.id}</span>, made
            ${formatTime(user.created_at)} UTC.
            ${user.is_bootstrap ? html`<span class="admin-tag admin-tag--solid">bootstrap</span>` : ""}
            ${user.disabled_at === null ? "" : html`<span class="admin-tag">disabled</span>`}
          </p>
          <section class="admin-section">
            <h2>Book users</h2>
            ${
              bookUsers.length === 0
                ? html`<p>None linked.</p>`
                : html`<ul>
                    ${bookUsers.map(
                      (row) =>
                        html`<li>
                          <a href="/book-users/${row.id}">${row.username ?? row.id}</a> (by
                          ${row.linked_via})
                        </li>`,
                    )}
                  </ul>`
            }
            ${
              can(context.grants, "link_book_user", target)
                ? html`<form
                    class="admin-form"
                    method="post"
                    action="/server-users/${user.id}/link-code"
                  >
                    ${csrfField(context)}
                    <div><button type="submit">Make a link code</button></div>
                  </form>`
                : ""
            }
          </section>
          <section class="admin-section">
            <h2>Groups</h2>
            <ul>
              ${groups
                .filter((group) => memberOf.has(group.id))
                .map(
                  (group) =>
                    html`<li>
                      <a href="/groups/${group.id}">${group.name}</a>
                      ${
                        canManageMembers(group.id)
                          ? html`<form
                              class="admin-inline-form"
                              method="post"
                              action="/server-users/${user.id}/leave-group"
                            >
                              ${csrfField(context)}
                              <input type="hidden" name="group_id" value="${group.id}" />
                              <button
                                type="submit"
                                aria-label="Take ${user.username} out of ${group.name}"
                              >
                                ✕
                              </button>
                            </form>`
                          : ""
                      }
                    </li>`,
                )}
            </ul>
            ${memberOf.size === 0 ? html`<p>In no group.</p>` : ""}
            ${
              joinable.length === 0
                ? ""
                : html`<form
                    class="admin-form"
                    method="post"
                    action="/server-users/${user.id}/join-group"
                  >
                    ${csrfField(context)}
                    <div class="admin-form__field">
                      <label for="join-group">Add to group</label>
                      <select id="join-group" name="group_id">
                        ${joinable.map((group) => html`<option value="${group.id}">${group.name}</option>`)}
                      </select>
                    </div>
                    <div><button type="submit">Add</button></div>
                  </form>`
            }
          </section>
          <section class="admin-section">
            <h2>Server AI</h2>
            <p><a href="/jobs?server_user=${user.id}">Their AI jobs</a></p>
            ${
              licenses.length === 0
                ? html`<p>No running license.</p>`
                : html`<ul>
                    ${licenses.map(
                      (license) =>
                        html`<li>
                          <span class="admin-tag admin-tag--solid">licensed</span>
                          ${license.kind_name}, through
                          <a href="/groups/${license.group_id}">${license.group_name}</a>
                          ${license.ends_at === null ? "" : html`until ${formatTime(license.ends_at)} UTC`}
                        </li>`,
                    )}
                  </ul>`
            }
            ${
              requests.length === 0
                ? ""
                : html`<h3>License requests</h3>
                    <ul>
                      ${requests.map(
                        (request) =>
                          html`<li>
                            ${request.kind_name}, ${request.status}, asked
                            ${formatTime(request.created_at)} UTC
                          </li>`,
                      )}
                    </ul>
                    <p><a href="/license-requests?status=pending">Pending license requests</a></p>`
            }
            ${
              showContacts
                ? html`<h3>Contacts</h3>
                    ${
                      contacts.length === 0
                        ? html`<p>None.</p>`
                        : html`<ul>
                            ${contacts.map(
                              (contact) =>
                                html`<li>
                                  ${contact.kind}: ${contact.value}
                                  ${
                                    contact.verified_at === null
                                      ? html`<span class="admin-tag">not verified</span>`
                                      : html`<span class="admin-tag">verified</span>`
                                  }
                                </li>`,
                            )}
                          </ul>`
                    }`
                : ""
            }
          </section>
          ${
            can(context.grants, "view_grants", target)
              ? html`<section class="admin-section">
                  <h2>Roles</h2>
                  ${
                    grants.length === 0
                      ? html`<p>None.</p>`
                      : grants.map(
                          (grant) => html`<span class="admin-tag">${formatGrant(grant)}</span>`,
                        )
                  }
                  <p>
                    Console:
                    ${hasConsoleCredentials(user) ? "can log in" : "no password or authenticator"}.
                  </p>
                </section>`
              : ""
          }
          ${
            canRemoveServerUser(context.grants, grantee, context.groupsOf)
              ? html`<section class="admin-section">
                  <h2>Remove</h2>
                  <p>
                    Deletes this server user with their roles and group memberships. Their book
                    users stay, unlinked.
                  </p>
                  <form class="admin-form" method="post" action="/server-users/${user.id}/remove">
                    ${csrfField(context)}
                    ${confirmBox("remove-server-user-confirm", "Yes, remove this server user")}
                    <div><button type="submit" class="admin-button--danger">✕ Remove</button></div>
                  </form>
                </section>`
              : ""
          }`,
      ),
    );
  });

  router.post(
    "/server-users/:id/link-code",
    async (req: Request<{ id: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const user = await loadUser(req, res);
      if (user === undefined) return;
      if (!can(context.grants, "link_book_user", serverUserTarget(context, user.id))) {
        return refused(res, "Link code", "You cannot link book users to this server user.");
      }
      const at = now();
      const code = await deps.db.transaction(async (tx) => {
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "link_code_created",
            target_kind: "server_user",
            target_id: user.id,
          },
          at,
        );
        return createLinkCode(tx, user.id, context.user.id, at);
      });
      res.send(
        page(
          { title: "Link code", session: sessionOf(context), current: "server_users" },
          html`<p class="admin-notice">
              A book user enters this code in the app to link to ${user.username}. It works once,
              for ${LINK_CODE_TTL_MS / 60_000} minutes, and is not shown again:
              <br /><span class="admin-code">${formatLinkCode(code)}</span>
            </p>
            <p>
              <a class="admin-button" href="/server-users/${user.id}">Back to ${user.username}</a>
            </p>`,
        ),
      );
    },
  );

  router.post(
    "/server-users/:id/join-group",
    async (req: Request<{ id: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const form = readForm(req, res, GroupForm);
      if (form === undefined) return;
      const user = await loadUser(req, res);
      if (user === undefined) return;
      const group = await getGroup(deps.db, form.group_id);
      const grantee = await loadGrantee(deps.db, context, user);
      if (group === undefined || !canAddGroupMember(context.grants, group.id, grantee)) {
        return refused(res, "Add to group", "You cannot add this server user to that group.");
      }
      const at = now();
      await deps.db.transaction(async (tx) => {
        await addGroupMember(tx, group.id, user.id, context.user.id, at);
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "group_member_added",
            target_kind: "group",
            target_id: group.id,
            detail: { server_user_id: user.id },
          },
          at,
        );
      });
      res.redirect(303, `/server-users/${user.id}`);
    },
  );

  router.post(
    "/server-users/:id/leave-group",
    async (req: Request<{ id: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const form = readForm(req, res, GroupForm);
      if (form === undefined) return;
      const user = await loadUser(req, res);
      if (user === undefined) return;
      if (!can(context.grants, "manage_group_members", { kind: "group", id: form.group_id })) {
        return refused(res, "Leave group", "You cannot change that group's members.");
      }
      await deps.db.transaction(async (tx) => {
        if (!(await removeGroupMember(tx, form.group_id, user.id))) return;
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "group_member_removed",
            target_kind: "group",
            target_id: form.group_id,
            detail: { server_user_id: user.id },
          },
          now(),
        );
      });
      res.redirect(303, `/server-users/${user.id}`);
    },
  );

  router.post("/server-users/:id/remove", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    if (readForm(req, res, ConfirmForm) === undefined) return;
    const user = await loadUser(req, res);
    if (user === undefined) return;
    const grantee = await loadGrantee(deps.db, context, user);
    if (!canRemoveServerUser(context.grants, grantee, context.groupsOf)) {
      return refused(res, "Remove", "You cannot remove this server user.");
    }
    await deps.db.transaction(async (tx) => {
      if (!(await deleteServerUser(tx, user.id))) return;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "server_user_removed",
          target_kind: "server_user",
          target_id: user.id,
          detail: { username: user.username },
        },
        now(),
      );
    });
    res.redirect(303, "/server-users");
  });

  return router;
}
