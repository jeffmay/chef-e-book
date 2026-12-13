import { BookUserId, Companion, Username } from "@recipe-book/shared";
import { type } from "arktype";
import { type Request, type Response, Router } from "express";
import { recordAudit } from "../../audit/auditLog.ts";
import { licensedBookUsers } from "../../licenses/groupLicenses.ts";
import type { BookUserDirectory } from "../../bookUsers/bookUserDirectory.ts";
import {
  type BookUserRow,
  deleteBookUser,
  getBookUser,
  linkBookUser,
  listBookUsers,
  unlinkBookUser,
} from "../../bookUsers/bookUserRepository.ts";
import { can } from "../../permissions/permissions.ts";
import { listGroups } from "../../serverUsers/groups.ts";
import {
  findServerUserByUsername,
  insertServerUser,
  isUsernameTaken,
} from "../../serverUsers/serverUserRepository.ts";
import { GroupId } from "../../types/ids.ts";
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
import {
  bookUserTarget,
  confirmBox,
  formatTime,
  notFound,
  queryText,
  refused,
  serverUserTarget,
  sessionOf,
} from "./common.ts";

const LinkForm = Companion("LinkForm", type({ username: "string", "create?": "string" }));
const DeclineForm = Companion("DeclineForm", type({ device_id: "string" }));
const ConfirmForm = Companion("ConfirmForm", type({ confirm: "'yes'" }));

function serverUserCell(context: AdminContext, row: BookUserRow): SafeHtml | string {
  if (row.server_user_id === null || row.server_username === null) return "—";
  return can(context.grants, "view_identity", serverUserTarget(context, row.server_user_id))
    ? html`<a href="/server-users/${row.server_user_id}">${row.server_username}</a>`
    : "linked";
}

/** The filter form above a list: text and, when given, a group select. */
export function filterForm(
  action: string,
  text: string | undefined,
  groups: readonly { id: string; name: string }[],
  groupId: string | undefined,
  /** Whether "Licensed only" is ticked; absent leaves the box out. */
  licensedOnly?: boolean,
): SafeHtml {
  return html`<form class="admin-form" method="get" action="${action}">
    <div class="admin-form__field">
      <label for="filter-text">Username or id</label>
      <input id="filter-text" name="q" value="${text ?? ""}" />
    </div>
    <div class="admin-form__field">
      <label for="filter-group">Group</label>
      <select id="filter-group" name="group">
        <option value="">Any</option>
        ${groups.map(
          (group) =>
            html`<option value="${group.id}" ${group.id === groupId ? html`selected` : ""}>
              ${group.name}
            </option>`,
        )}
      </select>
    </div>
    ${
      licensedOnly === undefined
        ? ""
        : html`<div>
            <input
              type="checkbox"
              id="filter-licensed"
              name="licensed"
              value="yes"
              ${licensedOnly ? html`checked` : ""}
            />
            <label for="filter-licensed" class="admin-inline-label">Licensed only</label>
          </div>`
    }
    <div><button type="submit">Filter</button></div>
  </form>`;
}

function detailSection(
  account: Awaited<ReturnType<BookUserDirectory["account"]>>,
  books: Awaited<ReturnType<BookUserDirectory["books"]>>,
): SafeHtml {
  if (account === undefined) {
    return html`<p class="admin-notice">This server holds no account for this book user.</p>`;
  }
  return html`<section class="admin-section">
    <h2>Account</h2>
    <table class="admin-table">
      <tbody>
        <tr>
          <th>Name</th>
          <td>${account.name}</td>
        </tr>
        <tr>
          <th>Joined</th>
          <td>${formatTime(account.created_at)}</td>
        </tr>
        <tr>
          <th>Passkeys</th>
          <td>${account.passkeys.length}</td>
        </tr>
        <tr>
          <th>Servers</th>
          <td>${account.servers.map((server) => html`<div class="admin-code">${server}</div>`)}</td>
        </tr>
      </tbody>
    </table>
    <h2>Devices</h2>
    <table class="admin-table">
      <thead>
        <tr>
          <th>Device</th>
          <th>Added</th>
        </tr>
      </thead>
      <tbody>
        ${account.devices.map(
          (device) =>
            html`<tr>
              <td>${device.name} <span class="admin-code">${device.device_id}</span></td>
              <td>${formatTime(device.added_at)}</td>
            </tr>`,
        )}
      </tbody>
    </table>
    <h2>Books on this server</h2>
    ${
      books.length === 0
        ? html`<p>None.</p>`
        : html`<table class="admin-table">
            <thead>
              <tr>
                <th>Book</th>
                <th>Role</th>
              </tr>
            </thead>
            <tbody>
              ${books.map(
                (book) =>
                  html`<tr>
                    <td class="admin-code">${book.book_id}</td>
                    <td>${book.role}</td>
                  </tr>`,
              )}
            </tbody>
          </table>`
    }
  </section>`;
}

/** `/book-users`: the accounts people made on their devices that this server has seen. */
export function createBookUserPagesRouter(deps: AdminAppDependencies): Router {
  const router = Router();
  const now = deps.now ?? Date.now;

  async function loadRow(req: Request<{ id: string }>, res: Response) {
    const id = BookUserId.type(req.params.id);
    const row = id instanceof type.errors ? undefined : await getBookUser(deps.db, id);
    if (
      row === undefined ||
      !can(adminOf(req).grants, "view_identity", bookUserTarget(adminOf(req), row.server_user_id))
    ) {
      notFound(res, "Book user", "There is no such book user.");
      return undefined;
    }
    return row;
  }

  router.get("/book-users", async (req: Request, res: Response) => {
    const context = adminOf(req);
    const text = queryText(req, "q");
    const group = GroupId.type(queryText(req, "group"));
    const groupId = group instanceof type.errors ? undefined : group;
    const groups = (await listGroups(deps.db)).filter((g) =>
      can(context.grants, "view_identity", { kind: "group", id: g.id }),
    );
    const licensedOnly = queryText(req, "licensed") === "yes";
    const at = (deps.now ?? Date.now)();
    const rows = (
      await listBookUsers(deps.db, {
        text,
        group_id: groupId,
        licensed_at: licensedOnly ? at : undefined,
      })
    ).filter((row) =>
      can(context.grants, "view_identity", bookUserTarget(context, row.server_user_id)),
    );
    const licensed = await licensedBookUsers(
      deps.db,
      rows.map((row) => row.id),
      at,
    );
    res.send(
      page(
        { title: "Book users", session: sessionOf(context), current: "book_users" },
        html`<p>The accounts people made on their devices that this server has seen.</p>
          ${filterForm("/book-users", text, groups, groupId, licensedOnly)}
          <table class="admin-table">
            <thead>
              <tr>
                <th>Username</th>
                <th>Id</th>
                <th>Server user</th>
                <th>Last seen (UTC)</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(
                (row) =>
                  html`<tr>
                    <td>
                      <a href="/book-users/${row.id}">${row.username ?? "(none)"}</a>
                      ${licensed.has(row.id) ? html`<span class="admin-tag admin-tag--solid">licensed</span>` : ""}
                    </td>
                    <td class="admin-code">${row.id}</td>
                    <td>${serverUserCell(context, row)}</td>
                    <td>${formatTime(row.last_seen_at)}</td>
                  </tr>`,
              )}
            </tbody>
          </table>
          ${rows.length === 0 ? html`<p>No book users match.</p>` : ""}`,
      ),
    );
  });

  router.get("/book-users/:id", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    const row = await loadRow(req, res);
    if (row === undefined) return;
    const target = bookUserTarget(context, row.server_user_id);
    const directory = deps.directory;
    const showDetails = directory !== undefined && can(context.grants, "view_details", target);
    const [account, books, pending, orphaned] = showDetails
      ? await Promise.all([
          directory.account(row.id),
          directory.books(row.id),
          directory.pendingDevices(row.id),
          directory.orphanedBooks(row.id),
        ])
      : [undefined, [], [], []];
    const canDecline = can(context.grants, "decline_device_request", target);
    const canLink = can(context.grants, "link_book_user", target);
    const canRemove = directory !== undefined && can(context.grants, "remove_book_user", target);

    const linkSection =
      row.server_user_id === null
        ? canLink
          ? html`<p>Not linked to a server user.</p>
              <form class="admin-form" method="post" action="/book-users/${row.id}/link">
                ${csrfField(context)}
                <div class="admin-form__field">
                  <label for="link-username">Server user's username</label>
                  <input
                    id="link-username"
                    name="username"
                    value="${row.username ?? ""}"
                    required
                  />
                </div>
                <div>
                  <input type="checkbox" id="link-create" name="create" value="yes" />
                  <label for="link-create" class="admin-inline-label">Make a new server user</label>
                </div>
                <div><button type="submit">Link</button></div>
              </form>`
          : html`<p>Not linked to a server user.</p>`
        : html`<p>Linked to ${serverUserCell(context, row)} (by ${row.linked_via}).</p>
            ${
              canLink
                ? html`<form class="admin-form" method="post" action="/book-users/${row.id}/unlink">
                    ${csrfField(context)}
                    <div><button type="submit">Unlink</button></div>
                  </form>`
                : ""
            }`;

    res.send(
      page(
        { title: row.username ?? row.id, session: sessionOf(context), current: "book_users" },
        html`<p>
            Book user <span class="admin-code">${row.id}</span>, last seen
            ${formatTime(row.last_seen_at)} UTC.
          </p>
          <section class="admin-section">
            <h2>Server user</h2>
            ${linkSection}
          </section>
          ${showDetails ? detailSection(account, books) : ""}
          ${
            pending.length === 0
              ? ""
              : html`<section class="admin-section">
                  <h2>Devices waiting to join</h2>
                  <p>Only one of the book user's own devices can approve a new device.</p>
                  <table class="admin-table">
                    <thead>
                      <tr>
                        <th>Device</th>
                        <th>Asked (UTC)</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${pending.map(
                        (waiting) =>
                          html`<tr>
                            <td>
                              ${waiting.device.name}
                              <span class="admin-code">${waiting.device.device_id}</span>
                            </td>
                            <td>${formatTime(waiting.requested_at)}</td>
                            <td>
                              ${
                                canDecline
                                  ? html`<form
                                      class="admin-inline-form"
                                      method="post"
                                      action="/book-users/${row.id}/decline-device"
                                    >
                                      ${csrfField(context)}
                                      <input
                                        type="hidden"
                                        name="device_id"
                                        value="${waiting.device.device_id}"
                                      />
                                      <button type="submit">Decline</button>
                                    </form>`
                                  : ""
                              }
                            </td>
                          </tr>`,
                      )}
                    </tbody>
                  </table>
                </section>`
          }
          ${
            canRemove
              ? html`<section class="admin-section">
                  <h2>Remove from this server</h2>
                  <p>
                    Deletes their account, username and book roles here. Their devices keep their
                    own copies, and they can join again.
                  </p>
                  ${
                    orphaned.length === 0
                      ? ""
                      : html`<p class="admin-notice">
                          They are the only owner of ${orphaned.length} book(s), which are deleted
                          from this server too:
                          ${orphaned.map(
                            (book) =>
                              html`<br /><span class="admin-code">${book.book_id}</span>
                                (${book.other_members} other member(s))`,
                          )}
                        </p>`
                  }
                  <form class="admin-form" method="post" action="/book-users/${row.id}/remove">
                    ${csrfField(context)}
                    ${confirmBox("remove-book-user-confirm", "Yes, remove this book user")}
                    <div><button type="submit" class="admin-button--danger">✕ Remove</button></div>
                  </form>
                </section>`
              : ""
          }`,
      ),
    );
  });

  router.post("/book-users/:id/link", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const form = readForm(req, res, LinkForm);
    if (form === undefined) return;
    const row = await loadRow(req, res);
    if (row === undefined) return;
    if (!can(context.grants, "link_book_user", bookUserTarget(context, row.server_user_id))) {
      return refused(res, "Link", "You cannot link this book user.");
    }
    const username = Username.type(form.username);
    if (username instanceof type.errors) {
      res.status(400).send(errorPage("Link", "That is not a username."));
      return;
    }
    const at = now();
    const existing = await findServerUserByUsername(deps.db, username);
    if (form.create === "yes" ? existing !== undefined : existing === undefined) {
      res
        .status(409)
        .send(
          errorPage(
            "Link",
            existing === undefined
              ? "There is no server user with that username."
              : "That username is taken. Link to it instead, or choose another.",
          ),
        );
      return;
    }
    if (
      existing !== undefined &&
      !can(context.grants, "link_book_user", serverUserTarget(context, existing.id))
    ) {
      return refused(res, "Link", "You cannot link book users to that server user.");
    }
    const linked = await deps.db
      .transaction(async (tx) => {
        const serverUser =
          existing ?? (await insertServerUser(tx, { username, created_by: context.user.id }, at));
        if (!(await linkBookUser(tx, row.id, serverUser.id, "admin", at))) return false;
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "book_user_linked",
            target_kind: "book_user",
            target_id: row.id,
            detail: { server_user_id: serverUser.id, created: existing === undefined },
          },
          at,
        );
        return true;
      })
      // Someone made a server user with this name after the lookup above
      .catch((error: unknown) => {
        if (isUsernameTaken(error)) return "taken" as const;
        throw error;
      });
    if (linked === "taken") {
      res
        .status(409)
        .send(
          errorPage("Link", "That username was just taken. Link to it instead, or choose another."),
        );
      return;
    }
    if (!linked) {
      res.status(409).send(errorPage("Link", "This book user is already linked."));
      return;
    }
    res.redirect(303, `/book-users/${row.id}`);
  });

  router.post("/book-users/:id/unlink", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const row = await loadRow(req, res);
    if (row === undefined) return;
    if (!can(context.grants, "link_book_user", bookUserTarget(context, row.server_user_id))) {
      return refused(res, "Unlink", "You cannot unlink this book user.");
    }
    await deps.db.transaction(async (tx) => {
      if (!(await unlinkBookUser(tx, row.id))) return;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "book_user_unlinked",
          target_kind: "book_user",
          target_id: row.id,
          detail: { server_user_id: row.server_user_id },
        },
        now(),
      );
    });
    res.redirect(303, `/book-users/${row.id}`);
  });

  router.post(
    "/book-users/:id/decline-device",
    async (req: Request<{ id: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const form = readForm(req, res, DeclineForm);
      if (form === undefined) return;
      const row = await loadRow(req, res);
      if (row === undefined || deps.directory === undefined) return;
      if (
        !can(context.grants, "decline_device_request", bookUserTarget(context, row.server_user_id))
      ) {
        return refused(res, "Decline", "You cannot decline this book user's devices.");
      }
      if (await deps.directory.declinePendingDevice(row.id, form.device_id)) {
        await recordAudit(
          deps.db,
          {
            actor: context.user.id,
            action: "device_request_declined",
            target_kind: "book_user",
            target_id: row.id,
            detail: { device_id: form.device_id },
          },
          now(),
        );
      }
      res.redirect(303, `/book-users/${row.id}`);
    },
  );

  router.post("/book-users/:id/remove", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    if (readForm(req, res, ConfirmForm) === undefined) return;
    const row = await loadRow(req, res);
    if (row === undefined) return;
    const directory = deps.directory;
    if (
      directory === undefined ||
      !can(context.grants, "remove_book_user", bookUserTarget(context, row.server_user_id))
    ) {
      return refused(res, "Remove", "You cannot remove this book user.");
    }
    // What remove deleted, not what orphanedBooks said: an owner added meanwhile keeps a book
    const deleted = await directory.remove(row.id);
    await deps.db.transaction(async (tx) => {
      await deleteBookUser(tx, row.id);
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "book_user_removed",
          target_kind: "book_user",
          target_id: row.id,
          detail: {
            username: row.username,
            deleted_books: deleted,
          },
        },
        now(),
      );
    });
    res.redirect(303, "/book-users");
  });

  return router;
}
