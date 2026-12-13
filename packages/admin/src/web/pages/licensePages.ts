import { Companion, LicenseRequestStatus } from "@recipe-book/shared";
import { type } from "arktype";
import { type Request, type Response, Router } from "express";
import { recordAudit } from "../../audit/auditLog.ts";
import {
  createLicenseKind,
  getLicenseKind,
  type LicenseKind,
  type LicenseKindFields,
  listLicenseKinds,
  setLicenseKindRetired,
  updateLicenseKind,
} from "../../licenses/licenseKinds.ts";
import {
  approveLicenseRequest,
  decideLicenseRequest,
  getLicenseRequest,
  type LicenseDestination,
  type LicenseRequest,
  listLicenseRequests,
} from "../../licenses/licenseRequests.ts";
import { can } from "../../permissions/permissions.ts";
import { getGroup } from "../../serverUsers/groups.ts";
import { GroupId, LicenseKindId, LicenseRequestId } from "../../types/ids.ts";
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
  formatTime,
  notFound,
  queryText,
  refused,
  serverUserTarget,
  sessionOf,
} from "./common.ts";

/** A limit field: blank is no limit, else a whole number of at least 1. */
const Limit = type("string.trim").pipe(
  (value) => (value === "" ? null : value),
  type("null").or(type("string.integer.parse").to("number.integer >= 1")),
);

const LicenseKindForm = Companion(
  "LicenseKindForm",
  type({
    name: type("string.trim").to("0 < string <= 64"),
    description: type("string.trim").to("string <= 500"),
    max_jobs_per_month: Limit,
    max_tokens_per_month: Limit,
    max_concurrent_jobs: Limit,
  }),
);

const ApproveForm = Companion(
  "ApproveForm",
  type({ destination: type("'personal'").or(GroupId.type) }),
);

/** A limit as the tables show it. */
function limitText(limit: number | null): string {
  return limit === null ? "no limit" : limit.toLocaleString("en-US");
}

/** The fields of a license kind form, filled with `kind` when editing one. */
function kindFields(prefix: string, kind?: LicenseKind): SafeHtml {
  const limit = (name: string, label: string, value: number | null | undefined) =>
    html`<div class="admin-form__field">
      <label for="${prefix}-${name}">${label}</label>
      <input
        id="${prefix}-${name}"
        name="${name}"
        inputmode="numeric"
        pattern="[0-9]*"
        value="${value ?? ""}"
      />
    </div>`;
  return html`<div class="admin-form__field">
      <label for="${prefix}-name" class="field-required">Name</label>
      <input id="${prefix}-name" name="name" maxlength="64" required value="${kind?.name ?? ""}" />
    </div>
    <div class="admin-form__field">
      <label for="${prefix}-description">Description</label>
      <input
        id="${prefix}-description"
        name="description"
        maxlength="500"
        value="${kind?.description ?? ""}"
      />
    </div>
    ${limit("max_jobs_per_month", "AI jobs a month (blank: no limit)", kind?.max_jobs_per_month)}
    ${limit("max_tokens_per_month", "Tokens a month (blank: no limit)", kind?.max_tokens_per_month)}
    ${limit("max_concurrent_jobs", "AI jobs at once (blank: no limit)", kind?.max_concurrent_jobs)}`;
}

/** `/license-kinds` (what a license allows) and `/license-requests` (book users asking for one). */
export function createLicensePagesRouter(deps: AdminAppDependencies): Router {
  const router = Router();
  const now = deps.now ?? Date.now;
  const GLOBAL = { kind: "global" } as const;

  async function loadKind(
    req: Request<{ id: string }>,
    res: Response,
  ): Promise<LicenseKind | undefined> {
    const id = LicenseKindId.type(req.params.id);
    const kind = id instanceof type.errors ? undefined : await getLicenseKind(deps.db, id);
    if (kind === undefined) notFound(res, "License kind", "There is no such license kind.");
    return kind;
  }

  router.get("/license-kinds", async (req: Request, res: Response) => {
    const context = adminOf(req);
    const kinds = await listLicenseKinds(deps.db, { withRetired: true });
    const canEdit = can(context.grants, "edit_license_kinds", GLOBAL);
    res.send(
      page(
        { title: "License kinds", session: sessionOf(context), current: "license_kinds" },
        html`<p>What a license allows. Groups hold licenses; their members get Server AI.</p>
          <table class="admin-table">
            <thead>
              <tr>
                <th>Kind</th>
                <th>Description</th>
                <th>Jobs a month</th>
                <th>Tokens a month</th>
                <th>At once</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${kinds.map(
                (kind) =>
                  html`<tr>
                    <td>
                      ${canEdit ? html`<a href="/license-kinds/${kind.id}">${kind.name}</a>` : kind.name}
                    </td>
                    <td>${kind.description}</td>
                    <td>${limitText(kind.max_jobs_per_month)}</td>
                    <td>${limitText(kind.max_tokens_per_month)}</td>
                    <td>${limitText(kind.max_concurrent_jobs)}</td>
                    <td>
                      ${kind.retired_at === null ? "" : html`<span class="admin-tag">retired</span>`}
                    </td>
                  </tr>`,
              )}
            </tbody>
          </table>
          ${
            canEdit
              ? html`<section class="admin-section">
                  <h2>New license kind</h2>
                  <form
                    class="admin-form admin-form--stacked"
                    method="post"
                    action="/license-kinds"
                  >
                    ${csrfField(context)} ${kindFields("new-kind")}
                    <div><button type="submit">Make</button></div>
                  </form>
                </section>`
              : ""
          }`,
      ),
    );
  });

  /** The checked form, or `undefined` after answering. */
  function readKindForm(req: Request, res: Response): LicenseKindFields | undefined {
    const form = readForm(req, res, LicenseKindForm);
    if (form === undefined) return undefined;
    return {
      name: form.name,
      description: form.description,
      max_jobs_per_month: form.max_jobs_per_month,
      max_tokens_per_month: form.max_tokens_per_month,
      max_concurrent_jobs: form.max_concurrent_jobs,
    };
  }

  router.post("/license-kinds", async (req: Request, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    if (!can(context.grants, "edit_license_kinds", GLOBAL)) {
      return refused(res, "New license kind", "You cannot change license kinds.");
    }
    const fields = readKindForm(req, res);
    if (fields === undefined) return;
    const at = now();
    const kind = await deps.db.transaction(async (tx) => {
      const made = await createLicenseKind(tx, fields, at);
      if (made === undefined) return undefined;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "license_kind_created",
          target_kind: "license_kind",
          target_id: made.id,
          detail: { ...fields },
        },
        at,
      );
      return made;
    });
    if (kind === undefined) {
      res
        .status(409)
        .send(errorPage("New license kind", "There is already a license kind with that name."));
      return;
    }
    res.redirect(303, "/license-kinds");
  });

  router.get("/license-kinds/:id", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    if (!can(context.grants, "edit_license_kinds", GLOBAL)) {
      return notFound(res, "License kind", "There is no such license kind.");
    }
    const kind = await loadKind(req, res);
    if (kind === undefined) return;
    res.send(
      page(
        { title: kind.name, session: sessionOf(context), current: "license_kinds" },
        html`<p>
            License kind <span class="admin-code">${kind.id}</span>, made
            ${formatTime(kind.created_at)} UTC.
            ${kind.retired_at === null ? "" : html`Retired ${formatTime(kind.retired_at)} UTC.`}
          </p>
          <form
            class="admin-form admin-form--stacked"
            method="post"
            action="/license-kinds/${kind.id}"
          >
            ${csrfField(context)} ${kindFields("edit-kind", kind)}
            <div><button type="submit">✔︎ Save</button></div>
          </form>
          <section class="admin-section">
            <h2>${kind.retired_at === null ? "Retire" : "Bring back"}</h2>
            <p>
              ${
                kind.retired_at === null
                  ? "A retired kind can no longer be asked for or given. Licenses of it keep running."
                  : "Book users can ask for it again, and admins can give it."
              }
            </p>
            <form
              class="admin-inline-form"
              method="post"
              action="/license-kinds/${kind.id}/${kind.retired_at === null ? "retire" : "restore"}"
            >
              ${csrfField(context)}
              <button type="submit">${kind.retired_at === null ? "Retire" : "Bring back"}</button>
            </form>
          </section>`,
      ),
    );
  });

  router.post("/license-kinds/:id", async (req: Request<{ id: string }>, res: Response) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    if (!can(context.grants, "edit_license_kinds", GLOBAL)) {
      return refused(res, "License kind", "You cannot change license kinds.");
    }
    const kind = await loadKind(req, res);
    if (kind === undefined) return;
    const fields = readKindForm(req, res);
    if (fields === undefined) return;
    const changed = await deps.db.transaction(async (tx) => {
      if (!(await updateLicenseKind(tx, kind.id, fields))) return false;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "license_kind_changed",
          target_kind: "license_kind",
          target_id: kind.id,
          detail: { ...fields },
        },
        now(),
      );
      return true;
    });
    if (!changed) {
      res
        .status(409)
        .send(errorPage("License kind", "There is already a license kind with that name."));
      return;
    }
    res.redirect(303, "/license-kinds");
  });

  for (const [path, retire] of [
    ["retire", true],
    ["restore", false],
  ] as const) {
    router.post(
      `/license-kinds/:id/${path}`,
      async (req: Request<{ id: string }>, res: Response) => {
        const context = adminOf(req);
        if (!allowChange(req, res, deps, context)) return;
        if (!can(context.grants, "edit_license_kinds", GLOBAL)) {
          return refused(res, "License kind", "You cannot change license kinds.");
        }
        const kind = await loadKind(req, res);
        if (kind === undefined) return;
        const at = now();
        await deps.db.transaction(async (tx) => {
          await setLicenseKindRetired(tx, kind.id, retire ? at : null);
          await recordAudit(
            tx,
            {
              actor: context.user.id,
              action: retire ? "license_kind_retired" : "license_kind_restored",
              target_kind: "license_kind",
              target_id: kind.id,
            },
            at,
          );
        });
        res.redirect(303, `/license-kinds/${kind.id}`);
      },
    );
  }

  /** The groups an approval may put a request's license in, by the actor's grants. */
  function destinations(context: AdminContext, request: LicenseRequest) {
    return {
      personal: can(context.grants, "create_groups", GLOBAL),
      groups: context
        .groupsOf(request.server_user_id)
        .filter((id) => can(context.grants, "assign_license", { kind: "group", id })),
    };
  }

  function requestActions(
    context: AdminContext,
    request: LicenseRequest,
    groupNames: ReadonlyMap<string, string>,
  ): SafeHtml | string {
    if (
      request.status !== "pending" ||
      !can(
        context.grants,
        "approve_license_request",
        serverUserTarget(context, request.server_user_id),
      )
    ) {
      return "";
    }
    const where = destinations(context, request);
    const selectId = `approve-destination-${request.id}`;
    return html`${
        where.personal || where.groups.length > 0
          ? html`<form
              class="admin-inline-form"
              method="post"
              action="/license-requests/${request.id}/approve"
            >
              ${csrfField(context)}
              <label for="${selectId}">License for</label>
              <select id="${selectId}" name="destination">
                ${where.personal ? html`<option value="personal">${request.server_username}'s own group</option>` : ""}
                ${where.groups.map(
                  (id) => html`<option value="${id}">group ${groupNames.get(id) ?? id}</option>`,
                )}
              </select>
              <button type="submit">✔︎ Approve</button>
            </form>`
          : ""
      }
      <form
        class="admin-inline-form"
        method="post"
        action="/license-requests/${request.id}/decline"
      >
        ${csrfField(context)}
        <button type="submit" class="admin-button--danger">✕ Decline</button>
      </form>`;
  }

  router.get("/license-requests", async (req: Request, res: Response) => {
    const context = adminOf(req);
    const wanted = queryText(req, "status") ?? "pending";
    const status = LicenseRequestStatus.type(wanted);
    const requests = (
      await listLicenseRequests(deps.db, {
        status: status instanceof type.errors ? undefined : status,
      })
    ).filter((request) =>
      can(context.grants, "view_identity", serverUserTarget(context, request.server_user_id)),
    );
    const groupIds = new Set(requests.flatMap((r) => context.groupsOf(r.server_user_id)));
    const groupNames = new Map<string, string>();
    for (const id of groupIds) {
      const group = await getGroup(deps.db, id);
      if (group !== undefined) groupNames.set(id, group.name);
    }
    const statuses = ["pending", "approved", "declined", "withdrawn", "all"];
    res.send(
      page(
        { title: "License requests", session: sessionOf(context), current: "license_requests" },
        html`<p>
            Book users ask for Server AI with a verified email address or phone number. Approving
            starts the license now: in a new group named after the server user, or in a group they
            are in.
          </p>
          <form class="admin-form" method="get" action="/license-requests">
            <div class="admin-form__field">
              <label for="license-requests-status">Show</label>
              <select id="license-requests-status" name="status">
                ${statuses.map(
                  (value) =>
                    html`<option value="${value}" ${value === wanted ? "selected" : ""}>
                      ${value}
                    </option>`,
                )}
              </select>
            </div>
            <div><button type="submit">Show</button></div>
          </form>
          <table class="admin-table">
            <thead>
              <tr>
                <th>Asked (UTC)</th>
                <th>Server user</th>
                <th>Book user</th>
                <th>License</th>
                <th>Contact</th>
                <th>State</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${requests.map((request) => {
                const target = serverUserTarget(context, request.server_user_id);
                return html`<tr>
                  <td>${formatTime(request.created_at)}</td>
                  <td>
                    <a href="/server-users/${request.server_user_id}">${request.server_username}</a>
                  </td>
                  <td>
                    ${
                      can(
                        context.grants,
                        "view_identity",
                        bookUserTarget(context, request.server_user_id),
                      )
                        ? html`<a href="/book-users/${request.book_user_id}"
                            >${request.book_username ?? request.book_user_id}</a
                          >`
                        : (request.book_username ?? request.book_user_id)
                    }
                  </td>
                  <td>${request.kind_name}</td>
                  <td>
                    ${
                      request.contact_value === null
                        ? "—"
                        : can(context.grants, "view_contacts", target)
                          ? html`${request.contact_value}
                            ${request.contact_verified ? html`<span class="admin-tag">verified</span>` : ""}`
                          : html`${request.contact_kind}
                            ${request.contact_verified ? html`<span class="admin-tag">verified</span>` : ""}`
                    }
                  </td>
                  <td>
                    ${request.status}
                    ${request.decided_by_username === null ? "" : html` by ${request.decided_by_username}`}
                  </td>
                  <td>${requestActions(context, request, groupNames)}</td>
                </tr>`;
              })}
            </tbody>
          </table>
          ${requests.length === 0 ? html`<p>No license requests to show.</p>` : ""}`,
      ),
    );
  });

  async function loadRequest(
    req: Request<{ id: string }>,
    res: Response,
    context: AdminContext,
  ): Promise<LicenseRequest | undefined> {
    const id = LicenseRequestId.type(req.params.id);
    const request = id instanceof type.errors ? undefined : await getLicenseRequest(deps.db, id);
    if (
      request === undefined ||
      !can(context.grants, "view_identity", serverUserTarget(context, request.server_user_id))
    ) {
      notFound(res, "License request", "There is no such license request.");
      return undefined;
    }
    if (
      !can(
        context.grants,
        "approve_license_request",
        serverUserTarget(context, request.server_user_id),
      )
    ) {
      refused(res, "License request", "You cannot decide this request.");
      return undefined;
    }
    if (request.status !== "pending") {
      res.status(409).send(errorPage("License request", "This request has already been decided."));
      return undefined;
    }
    return request;
  }

  router.post(
    "/license-requests/:id/approve",
    async (req: Request<{ id: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const form = readForm(req, res, ApproveForm);
      if (form === undefined) return;
      const request = await loadRequest(req, res, context);
      if (request === undefined) return;
      const where = destinations(context, request);
      let destination: LicenseDestination;
      if (form.destination === "personal") {
        if (!where.personal) {
          return refused(res, "Approve", "You cannot make a group for this license.");
        }
        destination = { kind: "personal" };
      } else {
        const groupId = form.destination;
        if (!where.groups.includes(groupId)) {
          return refused(res, "Approve", "You cannot give that group a license.");
        }
        destination = { kind: "group", id: groupId };
      }
      const at = now();
      const groupId = await deps.db.transaction(async (tx) => {
        const approved = await approveLicenseRequest(tx, request, destination, context.user.id, at);
        if (approved === undefined) return undefined;
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "license_request_approved",
            target_kind: "license_request",
            target_id: request.id,
            detail: {
              server_user_id: request.server_user_id,
              kind: request.kind_name,
              group_id: approved,
            },
          },
          at,
        );
        return approved;
      });
      if (groupId === undefined) {
        res
          .status(409)
          .send(errorPage("License request", "This request has already been decided."));
        return;
      }
      res.redirect(303, `/groups/${groupId}`);
    },
  );

  router.post(
    "/license-requests/:id/decline",
    async (req: Request<{ id: string }>, res: Response) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const request = await loadRequest(req, res, context);
      if (request === undefined) return;
      const at = now();
      await deps.db.transaction(async (tx) => {
        if (!(await decideLicenseRequest(tx, request.id, "declined", context.user.id, at))) return;
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: "license_request_declined",
            target_kind: "license_request",
            target_id: request.id,
            detail: { server_user_id: request.server_user_id, kind: request.kind_name },
          },
          at,
        );
      });
      res.redirect(303, "/license-requests");
    },
  );

  return router;
}
