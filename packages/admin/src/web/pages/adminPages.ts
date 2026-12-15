import { Companion, randomId, Username } from "@recipe-book/shared";
import { type } from "arktype";
import { type Request, type Response, Router } from "express";
import { recordAudit } from "../../audit/auditLog.ts";
import { formatGrant, parseGrant } from "../../permissions/grant.ts";
import {
  canCreateAdmins,
  canGrant,
  canManageAdmin,
  can,
  type Grantee,
  roleOn,
} from "../../permissions/permissions.ts";
import {
  type AdminSummary,
  hasConsoleCredentials,
  listAdmins,
  loadGroupNames,
} from "../../serverUsers/admins.ts";
import { addGroupMember, getGroup } from "../../serverUsers/groups.ts";
import {
  addGrant,
  endAdminSessions,
  findServerUserByUsername,
  getGrant,
  getServerUser,
  insertServerUser,
  isUsernameTaken,
  listGrants,
  removeGrant,
  type ServerUser,
} from "../../serverUsers/serverUserRepository.ts";
import { createSetupToken } from "../../serverUsers/setupTokens.ts";
import { GrantId, ServerUserId } from "../../types/ids.ts";
import {
  type AdminAppDependencies,
  type AdminContext,
  adminOf,
  allowChange,
  csrfField,
  readForm,
} from "../adminRequest.ts";
import { html, type SafeHtml } from "../html.ts";
import { errorPage, page } from "../layout.ts";
import { formatTime, granteeOf, loadGrantee, sessionOf } from "./common.ts";
import { readRows } from "../../db/rows.ts";

const GiveRoleForm = Companion("GiveRoleForm", type({ username: "string", grant: "string" }));

const AuditRow = Companion(
  "AuditRow",
  type({
    at: "number.epoch",
    actor: "string | null",
    action: "string",
    target_kind: "string",
    target_id: "string",
    detail: "Record<string, unknown>",
  }),
);

/** The page shown after making a setup link: the only time the link is ever shown. */
function setupLinkPage(
  deps: AdminAppDependencies,
  context: AdminContext,
  user: ServerUser,
  token: string,
  intro: string,
): string {
  const link = `${deps.publicUrl}/setup/${token}`;
  return page(
    { title: "Setup link", session: sessionOf(context), current: "admins" },
    html`<p>${intro}</p>
      <p class="admin-notice">
        Send this link to ${user.username}. It works once, for 7 days, and is not shown again:
        <br /><span class="admin-code">${link}</span>
      </p>
      <p><a class="admin-button" href="/admins">Back to admins</a></p>`,
  );
}

function adminRow(
  context: AdminContext,
  admin: AdminSummary,
  groupNames: ReadonlyMap<string, string>,
) {
  const grantee = granteeOf(context, admin.user, admin.grants);
  const groups = context.groupsOf(admin.user.id).map((id) => groupNames.get(id) ?? id);
  const manageable = canManageAdmin(context.grants, grantee, context.groupsOf);
  return html`<tr>
    <td>
      ${admin.user.username}
      ${admin.user.is_bootstrap ? html`<span class="admin-tag admin-tag--solid">bootstrap</span>` : ""}
      <br /><span class="admin-code">${admin.user.id}</span>
    </td>
    <td>
      ${groups.length === 0 ? "—" : groups.map((name) => html`<span class="admin-tag">${name}</span>`)}
    </td>
    <td>
      ${admin.grants.map(
        (grant) =>
          html`<div>
            <span class="admin-tag">${formatGrant(grant)}</span>
            ${
              canGrant(context.grants, grantee, grant, context.groupsOf)
                ? html`<form
                    class="admin-inline-form"
                    method="post"
                    action="/admins/grants/${grant.id}/revoke"
                  >
                    ${csrfField(context)}
                    <button
                      type="submit"
                      aria-label="Take ${formatGrant(grant)} from ${admin.user.username}"
                    >
                      ✕
                    </button>
                  </form>`
                : ""
            }
          </div>`,
      )}
    </td>
    <td>
      ${hasConsoleCredentials(admin.user) ? "Ready" : "Needs setup"}
      ${
        manageable
          ? html`<form
              class="admin-inline-form"
              method="post"
              action="/admins/${admin.user.id}/setup-link"
            >
              ${csrfField(context)}
              <button type="submit">Make a setup link</button>
            </form>`
          : ""
      }
    </td>
  </tr>`;
}

function giveRoleForm(context: AdminContext): SafeHtml {
  return html`<section class="admin-section">
    <h2>Give a role</h2>
    <p>
      Write the grant as <span class="admin-code">role/*</span>,
      <span class="admin-code">role/group:&lt;id&gt;</span> or
      <span class="admin-code">role/server_user:&lt;id&gt;</span>, where the role is monitor,
      maintainer, manager or owner. A username the server does not have yet becomes a new server
      user (in the grant's group) with a setup link.
    </p>
    <form class="admin-form" method="post" action="/admins/grants">
      ${csrfField(context)}
      <div class="admin-form__field">
        <label for="give-role-username" class="field-required">Username</label>
        <input id="give-role-username" name="username" required />
      </div>
      <div class="admin-form__field">
        <label for="give-role-grant" class="field-required">Grant</label>
        <input id="give-role-grant" name="grant" required />
      </div>
      <div><button type="submit">Give</button></div>
    </form>
  </section>`;
}

/** The overview, the admins page (grants and setup links) and the audit log. */
export function createAdminPagesRouter(deps: AdminAppDependencies): Router {
  const router = Router();
  const now = deps.now ?? Date.now;

  router.get("/", (req: Request, res: Response) => {
    const context = adminOf(req);
    res.send(
      page(
        { title: "Overview", session: sessionOf(context), current: "overview" },
        html`<p>Logged in as ${context.user.username}.</p>
          ${
            context.user.is_bootstrap
              ? html`<p class="admin-notice">
                  This is the bootstrap admin. Keep it for emergencies, and give everyday admins
                  their own accounts on the Admins page.
                </p>`
              : ""
          }
          <h2>Your roles</h2>
          <ul>
            ${context.grants.map((grant) => html`<li><span class="admin-tag">${formatGrant(grant)}</span></li>`)}
          </ul>`,
      ),
    );
  });

  router.get("/admins", async (req: Request, res: Response) => {
    const context = adminOf(req);
    const [admins, groupNames] = await Promise.all([listAdmins(deps.db), loadGroupNames(deps.db)]);
    const visible = admins.filter(
      (admin) =>
        admin.user.id === context.user.id ||
        can(context.grants, "view_grants", {
          kind: "server_user",
          id: admin.user.id,
          group_ids: [...context.groupsOf(admin.user.id)],
        }),
    );
    res.send(
      page(
        { title: "Admins", session: sessionOf(context), current: "admins" },
        html`<p>Server users who hold a role. Managers see the admins they manage.</p>
          <table class="admin-table">
            <thead>
              <tr>
                <th>Admin</th>
                <th>Groups</th>
                <th>Roles</th>
                <th>Console</th>
              </tr>
            </thead>
            <tbody>
              ${visible.map((admin) => adminRow(context, admin, groupNames))}
            </tbody>
          </table>
          ${canCreateAdmins(context.grants) ? giveRoleForm(context) : ""}`,
      ),
    );
  });

  router.post("/admins/grants", async (req: Request, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, GiveRoleForm);
    if (form === undefined) return;
    const username = Username.type(form.username);
    const grant = parseGrant(form.grant);
    if (username instanceof type.errors || grant === undefined) {
      res
        .status(400)
        .send(errorPage("Give a role", "Check the username and the grant (such as monitor/*)."));
      return;
    }
    const refused = () =>
      res
        .status(403)
        .send(errorPage("Give a role", `You cannot give ${formatGrant(grant)} to ${username}.`));
    const at = now();
    const existing = await findServerUserByUsername(deps.db, username);

    if (existing !== undefined) {
      const grantee = await loadGrantee(deps.db, context, existing);
      if (!canGrant(context.grants, grantee, grant, context.groupsOf)) return refused();
      const token = await deps.db.transaction(async (tx) => {
        await addGrant(tx, existing.id, grant, context.user.id, at);
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "grant_added",
            target_kind: "server_user",
            target_id: existing.id,
            detail: { grant: formatGrant(grant) },
          },
          at,
        );
        return hasConsoleCredentials(existing)
          ? undefined
          : createSetupToken(tx, existing.id, context.user.id, at);
      });
      if (token === undefined) {
        res.redirect(303, "/admins");
        return;
      }
      res.send(
        setupLinkPage(
          deps,
          context,
          existing,
          token,
          `${username} now holds ${formatGrant(grant)}.`,
        ),
      );
      return;
    }

    // A new server user joins the group its grant is over, so an owner of a group makes admins
    // only within that group
    const groupId = grant.scope.kind === "group" ? grant.scope.id : undefined;
    if (groupId !== undefined && (await getGroup(deps.db, groupId)) === undefined) {
      res.status(400).send(errorPage("Give a role", "There is no group with that id."));
      return;
    }
    const id = randomId(ServerUserId);
    const newcomer: Grantee = {
      id,
      group_ids: groupId === undefined ? [] : [groupId],
      grants: [],
      is_bootstrap: false,
    };
    const groupsOf = (of: ServerUserId) => (of === id ? newcomer.group_ids : context.groupsOf(of));
    if (!canCreateAdmins(context.grants) || !canGrant(context.grants, newcomer, grant, groupsOf)) {
      return refused();
    }
    const made = await deps.db
      .transaction(async (tx) => {
        const created = await insertServerUser(
          tx,
          { id, username, created_by: context.user.id },
          at,
        );
        if (groupId !== undefined) await addGroupMember(tx, groupId, id, context.user.id, at);
        await addGrant(tx, id, grant, context.user.id, at);
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "admin_created",
            target_kind: "server_user",
            target_id: id,
            detail: { username, grant: formatGrant(grant) },
          },
          at,
        );
        return { user: created, token: await createSetupToken(tx, id, context.user.id, at) };
      })
      // Someone made a server user with this name after the lookup above
      .catch((error: unknown) => {
        if (isUsernameTaken(error)) return undefined;
        throw error;
      });
    if (made === undefined) {
      res
        .status(409)
        .send(
          errorPage(
            "Give a role",
            `Someone else just made a server user named ${username}. Try again to give them the role, or choose another username.`,
          ),
        );
      return;
    }
    const { user, token } = made;
    res.send(
      setupLinkPage(deps, context, user, token, `Created ${username} with ${formatGrant(grant)}.`),
    );
  });

  router.post(
    "/admins/grants/:grantId/revoke",
    async (req: Request<{ grantId: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const grantId = GrantId.type(req.params.grantId);
      const grant = grantId instanceof type.errors ? undefined : await getGrant(deps.db, grantId);
      const holder =
        grant === undefined ? undefined : await getServerUser(deps.db, grant.server_user_id);
      if (grant === undefined || holder === undefined) {
        res.status(404).send(errorPage("Take a role", "That grant no longer exists."));
        return;
      }
      const grantee = await loadGrantee(deps.db, context, holder);
      if (!canGrant(context.grants, grantee, grant, context.groupsOf)) {
        res.status(403).send(errorPage("Take a role", "You cannot take that grant."));
        return;
      }
      const at = now();
      await deps.db.transaction(async (tx) => {
        await removeGrant(tx, grant.id);
        // Without a grant the console is closed to them, so end any session they have
        if ((await listGrants(tx, holder.id)).length === 0) await endAdminSessions(tx, holder.id);
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "grant_removed",
            target_kind: "server_user",
            target_id: holder.id,
            detail: { grant: formatGrant(grant) },
          },
          at,
        );
      });
      res.redirect(303, "/admins");
    },
  );

  router.post(
    "/admins/:serverUserId/setup-link",
    async (req: Request<{ serverUserId: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const id = ServerUserId.type(req.params.serverUserId);
      const user = id instanceof type.errors ? undefined : await getServerUser(deps.db, id);
      if (user === undefined) {
        res.status(404).send(errorPage("Setup link", "There is no such server user."));
        return;
      }
      const grantee = await loadGrantee(deps.db, context, user);
      if (!canManageAdmin(context.grants, grantee, context.groupsOf)) {
        res.status(403).send(errorPage("Setup link", "You cannot make a setup link for them."));
        return;
      }
      const at = now();
      const token = await deps.db.transaction(async (tx) => {
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "setup_link_created",
            target_kind: "server_user",
            target_id: user.id,
          },
          at,
        );
        return createSetupToken(tx, user.id, context.user.id, at);
      });
      res.send(
        setupLinkPage(
          deps,
          context,
          user,
          token,
          `Using it replaces ${user.username}'s password and authenticator.`,
        ),
      );
    },
  );

  router.get("/audit", async (req: Request, res: Response) => {
    const context = adminOf(req);
    if (roleOn(context.grants, { kind: "global" }) === undefined) {
      res
        .status(403)
        .send(errorPage("Audit log", "The audit log needs a role over everything (role/*)."));
      return;
    }
    const result = await deps.db.query(
      `SELECT a.at, u.username AS actor, a.action, a.target_kind, a.target_id, a.detail
       FROM audit_log a LEFT JOIN server_users u ON u.id = a.actor_server_user_id
       ORDER BY a.id DESC LIMIT 200`,
    );
    const entries = readRows(AuditRow, result.rows);
    res.send(
      page(
        { title: "Audit log", session: sessionOf(context), current: "audit" },
        html`<p>The latest 200 changes, newest first.</p>
          <table class="admin-table">
            <thead>
              <tr>
                <th>When (UTC)</th>
                <th>Who</th>
                <th>What</th>
                <th>To</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              ${entries.map(
                (entry) =>
                  html`<tr>
                    <td>${formatTime(entry.at)}</td>
                    <td>${entry.actor ?? "server"}</td>
                    <td>${entry.action}</td>
                    <td>${entry.target_kind} <span class="admin-code">${entry.target_id}</span></td>
                    <td class="admin-code">${JSON.stringify(entry.detail)}</td>
                  </tr>`,
              )}
            </tbody>
          </table>`,
      ),
    );
  });

  return router;
}
