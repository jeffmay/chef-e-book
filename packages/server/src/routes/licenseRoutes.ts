import {
  AttemptLimiter,
  type Contact,
  ContactId,
  type ContactDelivery,
  createLicenseRequest,
  type Db,
  decideLicenseRequest,
  deleteContact,
  getBookUser,
  getContact,
  getLicenseKind,
  getLicenseRequest,
  type LicenseRequest,
  LicenseKindId,
  LicenseRequestId,
  listContacts,
  listLicenseKinds,
  listLicenseRequests,
  normalizeContact,
  recordAudit,
  startContactVerification,
  verifyContact,
} from "@recipe-book/admin";
import {
  AddContactRequest,
  type ContactResponse,
  type ContactSummary,
  type ContactsResponse,
  type LicenseKindsResponse,
  type LicenseRequestResponse,
  type LicenseRequestsResponse,
  type LicenseRequestSummary,
  NewLicenseRequest,
  type UserId,
  VerifyContactRequest,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { Request, Response, Router } from "express";
import { ensureServerUser } from "../admin/serverUsers.ts";
import type { AuthServices } from "../auth/services.ts";
import { authOf } from "../middleware/requireUser.ts";

/** Codes a book user may have sent before a wait, and how long the wait is. */
const MAX_CODE_SENDS = 5;
const CODE_SEND_WINDOW_MS = 15 * 60 * 1000;

function contactSummary(contact: Contact): ContactSummary {
  return {
    id: contact.id,
    kind: contact.kind,
    value: contact.value,
    verified: contact.verified_at !== null,
  };
}

function requestSummary(request: LicenseRequest): LicenseRequestSummary {
  return {
    id: request.id,
    license_kind_id: request.license_kind_id,
    kind_name: request.kind_name,
    contact_id: request.contact_id,
    status: request.status,
    created_at: request.created_at,
    decided_at: request.decided_at,
  };
}

/**
 * Asking for a license, on the authenticated `/server-user` router:
 * - `GET /license-kinds` — the kinds that may be asked for.
 * - `GET /contacts`, `POST /contacts` `{ kind, value }` (sends a code; a book user with no server
 *   user here gets one), `POST /contacts/:id/verify` `{ code }`, `DELETE /contacts/:id`.
 * - `GET /license-requests`, `POST /license-requests` `{ license_kind_id, contact_id }` (needs a
 *   verified contact), `DELETE /license-requests/:id` (withdraws a pending one).
 */
export function addLicenseRoutes(
  router: Router,
  services: AuthServices,
  db: Db,
  delivery: ContactDelivery,
): void {
  const sends = new AttemptLimiter({
    max: MAX_CODE_SENDS,
    windowMs: CODE_SEND_WINDOW_MS,
    now: services.now,
  });

  async function linkedServerUser(userId: UserId) {
    const row = await getBookUser(db, userId);
    return row?.server_user_id ?? undefined;
  }

  router.get("/license-kinds", async (_req: Request, res: Response) => {
    const kinds = await listLicenseKinds(db);
    const body: LicenseKindsResponse = {
      kinds: kinds.map((kind) => ({
        id: kind.id,
        name: kind.name,
        description: kind.description,
        max_jobs_per_month: kind.max_jobs_per_month,
        max_tokens_per_month: kind.max_tokens_per_month,
        max_concurrent_jobs: kind.max_concurrent_jobs,
      })),
    };
    res.json(body);
  });

  router.get("/contacts", async (req: Request, res: Response) => {
    const serverUserId = await linkedServerUser(authOf(req).user_id);
    const contacts = serverUserId === undefined ? [] : await listContacts(db, serverUserId);
    const body: ContactsResponse = { contacts: contacts.map(contactSummary) };
    res.json(body);
  });

  router.post("/contacts", async (req: Request, res: Response) => {
    const body = AddContactRequest.type(req.body ?? {});
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const value = normalizeContact(body.kind, body.value);
    if (typeof value !== "string") {
      res.status(400).json({ error: value.problem });
      return;
    }
    const { user_id } = authOf(req);
    if (sends.blocked(user_id)) {
      res.status(429).json({ error: "Too many codes sent. Wait 15 minutes, then try again." });
      return;
    }
    const username = await services.users.reservedUsername(user_id);
    if (username === undefined) {
      res.status(409).json({ error: "Your account has no username on this server." });
      return;
    }
    const now = services.now();
    const started = await db.transaction(async (tx) => {
      const serverUserId = await ensureServerUser(tx, user_id, username, now);
      return startContactVerification(tx, serverUserId, body.kind, value, now);
    });
    if (started.code !== undefined) {
      sends.fail(user_id);
      await delivery.send({ kind: body.kind, to: value, code: started.code });
    }
    const reply: ContactResponse = { contact: contactSummary(started.contact) };
    res.status(started.code === undefined ? 200 : 201).json(reply);
  });

  /** Reads `:id` as a contact of the caller's server user; answers 404 when it is not one. */
  async function contactOf(req: Request, res: Response) {
    const id = ContactId.type(req.params["id"]);
    const serverUserId = await linkedServerUser(authOf(req).user_id);
    if (id instanceof type.errors || serverUserId === undefined) {
      res.status(404).json({ error: "You have no such contact here." });
      return undefined;
    }
    return { id, serverUserId };
  }

  router.post("/contacts/:id/verify", async (req: Request, res: Response) => {
    const body = VerifyContactRequest.type(req.body ?? {});
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const found = await contactOf(req, res);
    if (found === undefined) return;
    const outcome = await verifyContact(
      db,
      found.serverUserId,
      found.id,
      body.code,
      services.now(),
    );
    const answers = {
      wrong: [400, "That code is not right."],
      expired: [400, "That code has expired. Ask for a new one."],
      too_many_tries: [429, "Too many wrong codes. Ask for a new one."],
      not_found: [404, "You have no such contact here."],
    } as const;
    if (outcome !== "verified") {
      const [status, error] = answers[outcome];
      res.status(status).json({ error });
      return;
    }
    const contact = await getContact(db, found.serverUserId, found.id);
    if (contact === undefined) {
      res.status(404).json({ error: answers.not_found[1] });
      return;
    }
    const reply: ContactResponse = { contact: contactSummary(contact) };
    res.json(reply);
  });

  router.delete("/contacts/:id", async (req: Request, res: Response) => {
    const found = await contactOf(req, res);
    if (found === undefined) return;
    await deleteContact(db, found.serverUserId, found.id);
    res.json({});
  });

  router.get("/license-requests", async (req: Request, res: Response) => {
    const serverUserId = await linkedServerUser(authOf(req).user_id);
    const requests =
      serverUserId === undefined
        ? []
        : await listLicenseRequests(db, { server_user_id: serverUserId });
    const body: LicenseRequestsResponse = { requests: requests.map(requestSummary) };
    res.json(body);
  });

  router.post("/license-requests", async (req: Request, res: Response) => {
    const body = NewLicenseRequest.type(req.body ?? {});
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const { user_id } = authOf(req);
    const serverUserId = await linkedServerUser(user_id);
    if (serverUserId === undefined) {
      res.status(409).json({ error: "Add an email address or phone number first." });
      return;
    }
    const kindId = LicenseKindId.type(body.license_kind_id);
    const kind = kindId instanceof type.errors ? undefined : await getLicenseKind(db, kindId);
    if (kind === undefined || kind.retired_at !== null) {
      res.status(400).json({ error: "There is no such license here." });
      return;
    }
    const contactId = ContactId.type(body.contact_id);
    const contact =
      contactId instanceof type.errors ? undefined : await getContact(db, serverUserId, contactId);
    if (contact === undefined || contact.verified_at === null) {
      res.status(400).json({ error: "Verify an email address or phone number first." });
      return;
    }
    const now = services.now();
    const request = await db.transaction(async (tx) => {
      const id = await createLicenseRequest(
        tx,
        {
          server_user_id: serverUserId,
          book_user_id: user_id,
          license_kind_id: kind.id,
          contact_id: contact.id,
        },
        now,
      );
      await recordAudit(
        tx,
        {
          action: "license_requested",
          target_kind: "license_request",
          target_id: id,
          detail: { server_user_id: serverUserId, book_user_id: user_id, kind: kind.name },
        },
        now,
      );
      return getLicenseRequest(tx, id);
    });
    if (request === undefined) throw new Error("A new license request could not be read back");
    const reply: LicenseRequestResponse = { request: requestSummary(request) };
    res.status(201).json(reply);
  });

  router.delete("/license-requests/:id", async (req: Request, res: Response) => {
    const id = LicenseRequestId.type(req.params["id"]);
    const serverUserId = await linkedServerUser(authOf(req).user_id);
    const request =
      id instanceof type.errors || serverUserId === undefined
        ? undefined
        : await getLicenseRequest(db, id);
    if (request === undefined || request.server_user_id !== serverUserId) {
      res.status(404).json({ error: "You have no such license request here." });
      return;
    }
    const now = services.now();
    const withdrawn = await db.transaction(async (tx) => {
      if (!(await decideLicenseRequest(tx, request.id, "withdrawn", undefined, now))) return false;
      await recordAudit(
        tx,
        {
          action: "license_request_withdrawn",
          target_kind: "license_request",
          target_id: request.id,
        },
        now,
      );
      return true;
    });
    if (!withdrawn) {
      res.status(409).json({ error: "That request has already been decided." });
      return;
    }
    res.json({});
  });
}
