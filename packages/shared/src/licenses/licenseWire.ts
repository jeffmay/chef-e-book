import { type } from "arktype";
import { Companion } from "../types/companion.ts";
import { EnumCompanion } from "../types/enums.ts";

/**
 * What a server and the app send each other about licenses: Server AI is for book users whose
 * server user is in a group with a running license. A book user asks for one with a verified email
 * address or phone number, and an admin approves it.
 */

export const ContactKind = EnumCompanion("ContactKind", ["email", "phone"]);
export type ContactKind = typeof ContactKind.type.infer;

/** What a license allows. A `null` limit is no limit. */
export const LicenseKindSummary = Companion(
  "LicenseKindSummary",
  type({
    id: "string > 0",
    name: "string > 0",
    description: "string",
    max_jobs_per_month: "number.integer | null",
    max_tokens_per_month: "number.integer | null",
    max_concurrent_jobs: "number.integer | null",
  }),
);
export type LicenseKindSummary = typeof LicenseKindSummary.type.infer;

/** A license running now, for one of the groups the server user is in. */
export const LicenseSummary = Companion(
  "LicenseSummary",
  type({
    id: "string > 0",
    kind_name: "string > 0",
    group_name: "string > 0",
    starts_at: "number.epoch",
    ends_at: "number.epoch | null",
  }),
);
export type LicenseSummary = typeof LicenseSummary.type.infer;

export const ContactSummary = Companion(
  "ContactSummary",
  type({ id: "string > 0", kind: ContactKind.type, value: "string > 0", verified: "boolean" }),
);
export type ContactSummary = typeof ContactSummary.type.infer;

export const LicenseRequestStatus = EnumCompanion("LicenseRequestStatus", [
  "pending",
  "approved",
  "declined",
  "withdrawn",
]);
export type LicenseRequestStatus = typeof LicenseRequestStatus.type.infer;

export const LicenseRequestSummary = Companion(
  "LicenseRequestSummary",
  type({
    id: "string > 0",
    license_kind_id: "string > 0",
    kind_name: "string > 0",
    contact_id: "string > 0 | null",
    status: LicenseRequestStatus.type,
    created_at: "number.epoch",
    decided_at: "number.epoch | null",
  }),
);
export type LicenseRequestSummary = typeof LicenseRequestSummary.type.infer;

/** `GET /licenses/kinds`: the kinds a book user may ask for. */
export const LicenseKindsResponse = Companion(
  "LicenseKindsResponse",
  type({ kinds: LicenseKindSummary.type.array() }),
);
export type LicenseKindsResponse = typeof LicenseKindsResponse.type.infer;

/** `POST /contacts`: adds an email address or phone number and sends it a code. */
export const AddContactRequest = Companion(
  "AddContactRequest",
  type({ kind: ContactKind.type, value: "0 < string <= 254" }),
);
export type AddContactRequest = typeof AddContactRequest.type.infer;

/** `POST /contacts/:id/verify`. */
export const VerifyContactRequest = Companion(
  "VerifyContactRequest",
  type({ code: "0 < string <= 16" }),
);
export type VerifyContactRequest = typeof VerifyContactRequest.type.infer;

/** `POST /contacts` and `POST /contacts/:id/verify`. */
export const ContactResponse = Companion("ContactResponse", type({ contact: ContactSummary.type }));
export type ContactResponse = typeof ContactResponse.type.infer;

/** `GET /contacts`. */
export const ContactsResponse = Companion(
  "ContactsResponse",
  type({ contacts: ContactSummary.type.array() }),
);
export type ContactsResponse = typeof ContactsResponse.type.infer;

/** `POST /licenses/requests`: needs one of the server user's verified contacts. */
export const NewLicenseRequest = Companion(
  "NewLicenseRequest",
  type({ license_kind_id: "string > 0", contact_id: "string > 0" }),
);
export type NewLicenseRequest = typeof NewLicenseRequest.type.infer;

/** `POST /licenses/requests`. */
export const LicenseRequestResponse = Companion(
  "LicenseRequestResponse",
  type({ request: LicenseRequestSummary.type }),
);
export type LicenseRequestResponse = typeof LicenseRequestResponse.type.infer;

/** `GET /licenses/requests/mine`: the server user's requests, newest first. */
export const LicenseRequestsResponse = Companion(
  "LicenseRequestsResponse",
  type({ requests: LicenseRequestSummary.type.array() }),
);
export type LicenseRequestsResponse = typeof LicenseRequestsResponse.type.infer;
