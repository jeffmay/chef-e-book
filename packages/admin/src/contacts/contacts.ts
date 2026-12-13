import { randomInt } from "node:crypto";
import { Companion, ContactKind, randomId } from "@recipe-book/shared";
import { type } from "arktype";
import type { Queryable } from "../db/db.ts";
import { readRow, readRows } from "../db/rows.ts";
import { ContactId, ServerUserId } from "../types/ids.ts";
import { hashToken } from "../web/sessions.ts";

/** How long a verification code works, and how many wrong tries it takes. */
export const CONTACT_CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_CONTACT_CODE_ATTEMPTS = 5;

/** An email address: trimmed and lower-cased. */
export const EmailAddress = Companion(
  "EmailAddress",
  type("string.trim").pipe((value) => value.toLowerCase(), type("string.email <= 254")),
);

/** A phone number in E.164 form (`+` and up to 15 digits), with spaces, dots, dashes and brackets dropped. */
export const PhoneNumber = Companion(
  "PhoneNumber",
  type("string").pipe((value) => value.replace(/[\s.()-]/g, ""), type(/^\+[1-9]\d{6,14}$/)),
);

/** A contact value as stored, or why it is not one. */
export function normalizeContact(kind: ContactKind, value: string): string | { problem: string } {
  const checked = kind === "email" ? EmailAddress.type(value) : PhoneNumber.type(value);
  if (checked instanceof type.errors) {
    return {
      problem:
        kind === "email"
          ? "That is not an email address."
          : "Write the phone number with its country code, such as +1 555 010 0199.",
    };
  }
  return checked;
}

export const Contact = Companion(
  "Contact",
  type({
    id: ContactId.type,
    server_user_id: ServerUserId.type,
    kind: ContactKind.type,
    value: "string",
    verified_at: "number.epoch | null",
    code_expires_at: "number.epoch | null",
    attempts: "number.integer >= 0",
    created_at: "number.epoch",
  }),
);
export type Contact = typeof Contact.type.infer;

const COLUMNS =
  "id, server_user_id, kind, value, verified_at, code_expires_at, attempts, created_at";

function newCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * Adds a contact (or finds the one the server user already has) and gives it a new code to
 * verify, replacing any earlier code. A contact already verified gets no code.
 */
export async function startContactVerification(
  q: Queryable,
  serverUserId: ServerUserId,
  kind: ContactKind,
  value: string,
  now: number,
): Promise<{ contact: Contact; code?: string }> {
  const found = await q.query(
    `SELECT ${COLUMNS} FROM contacts WHERE server_user_id = $1 AND kind = $2 AND value = $3`,
    [serverUserId, kind, value],
  );
  const existing = readRow(Contact, found.rows);
  if (existing?.verified_at !== null && existing?.verified_at !== undefined) {
    return { contact: existing };
  }
  const code = newCode();
  const result = await q.query(
    `INSERT INTO contacts (id, server_user_id, kind, value, code_hash, code_expires_at, attempts, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, 0, $7)
     ON CONFLICT (server_user_id, kind, value)
       DO UPDATE SET code_hash = EXCLUDED.code_hash, code_expires_at = EXCLUDED.code_expires_at, attempts = 0
     RETURNING ${COLUMNS}`,
    [
      randomId(ContactId),
      serverUserId,
      kind,
      value,
      hashToken(code),
      now + CONTACT_CODE_TTL_MS,
      now,
    ],
  );
  const contact = readRow(Contact, result.rows);
  if (contact === undefined) throw new Error("Saving a contact returned nothing");
  return { contact, code };
}

export type VerifyOutcome = "verified" | "wrong" | "expired" | "too_many_tries" | "not_found";

/** Checks a code for one of a server user's contacts. Each wrong code uses up a try. */
export async function verifyContact(
  q: Queryable,
  serverUserId: ServerUserId,
  contactId: ContactId,
  code: string,
  now: number,
): Promise<VerifyOutcome> {
  const contact = await getContact(q, serverUserId, contactId);
  if (contact === undefined) return "not_found";
  if (contact.verified_at !== null) return "verified";
  if (contact.code_expires_at === null || contact.code_expires_at <= now) return "expired";
  if (contact.attempts >= MAX_CONTACT_CODE_ATTEMPTS) return "too_many_tries";
  const result = await q.query(
    `UPDATE contacts SET verified_at = $3, code_hash = NULL, code_expires_at = NULL
     WHERE id = $1 AND server_user_id = $2 AND code_hash = $4 AND attempts < $5`,
    [contactId, serverUserId, now, hashToken(code.replace(/\s/g, "")), MAX_CONTACT_CODE_ATTEMPTS],
  );
  if (result.affected === 1) return "verified";
  await q.query("UPDATE contacts SET attempts = attempts + 1 WHERE id = $1", [contactId]);
  return "wrong";
}

export async function getContact(
  q: Queryable,
  serverUserId: ServerUserId,
  contactId: ContactId,
): Promise<Contact | undefined> {
  const result = await q.query(
    `SELECT ${COLUMNS} FROM contacts WHERE id = $1 AND server_user_id = $2`,
    [contactId, serverUserId],
  );
  return readRow(Contact, result.rows);
}

/** A server user's contacts, verified first. */
export async function listContacts(q: Queryable, serverUserId: ServerUserId): Promise<Contact[]> {
  const result = await q.query(
    `SELECT ${COLUMNS} FROM contacts WHERE server_user_id = $1
     ORDER BY verified_at IS NULL, kind, value`,
    [serverUserId],
  );
  return readRows(Contact, result.rows);
}

const ContactOwner = Companion("ContactOwner", type({ server_user_id: ServerUserId.type }));

/** The server users with this verified contact (for adding a member by email or phone). */
export async function serverUsersWithContact(
  q: Queryable,
  kind: ContactKind,
  value: string,
): Promise<ServerUserId[]> {
  const result = await q.query(
    "SELECT DISTINCT server_user_id FROM contacts WHERE kind = $1 AND value = $2 AND verified_at IS NOT NULL",
    [kind, value],
  );
  return readRows(ContactOwner, result.rows).map((row) => row.server_user_id);
}

export async function deleteContact(
  q: Queryable,
  serverUserId: ServerUserId,
  contactId: ContactId,
): Promise<boolean> {
  const result = await q.query("DELETE FROM contacts WHERE id = $1 AND server_user_id = $2", [
    contactId,
    serverUserId,
  ]);
  return result.affected === 1;
}
