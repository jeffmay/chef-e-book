import { IdCompanion } from "@recipe-book/shared";

/** A server user: a per-server account in the admin database (see `docs/server-admin-plan.md`). */
export const ServerUserId = IdCompanion("ServerUserId", 12);
export type ServerUserId = typeof ServerUserId.type.infer;

/** A group of server users who share licenses and AI usage (a family). */
export const GroupId = IdCompanion("GroupId", 12);
export type GroupId = typeof GroupId.type.infer;

/** One role a server user holds over one scope. */
export const GrantId = IdCompanion("GrantId", 12);
export type GrantId = typeof GrantId.type.infer;

/** What a license allows. The seeded "unlimited" kind is `---unlimited`. */
export const LicenseKindId = IdCompanion("LicenseKindId", 12);
export type LicenseKindId = typeof LicenseKindId.type.infer;

/** A license a group holds (or held) for a time. */
export const GroupLicenseId = IdCompanion("GroupLicenseId", 12);
export type GroupLicenseId = typeof GroupLicenseId.type.infer;

/** A server user's email address or phone number. */
export const ContactId = IdCompanion("ContactId", 12);
export type ContactId = typeof ContactId.type.infer;

/** A book user's request for a license for their server user. */
export const LicenseRequestId = IdCompanion("LicenseRequestId", 12);
export type LicenseRequestId = typeof LicenseRequestId.type.infer;

/** One run of a server AI feature. */
export const AiJobId = IdCompanion("AiJobId", 12);
export type AiJobId = typeof AiJobId.type.infer;

/** One model prompt of an AI job. */
export const AiJobStepId = IdCompanion("AiJobStepId", 12);
export type AiJobStepId = typeof AiJobStepId.type.infer;

/** A worker that runs AI requests next to a model server. */
export const AiWorkerId = IdCompanion("AiWorkerId", 12);
export type AiWorkerId = typeof AiWorkerId.type.infer;

/** One model request waiting in, or run from, the AI queue. */
export const AiRequestId = IdCompanion("AiRequestId", 12);
export type AiRequestId = typeof AiRequestId.type.infer;
