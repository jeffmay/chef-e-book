import type { BookUserId } from "@recipe-book/shared";
import { getBookUser } from "../bookUsers/bookUserRepository.ts";
import type { Queryable } from "../db/db.ts";
import {
  activeLicensesOf,
  getGroupLicense,
  type GroupLicense,
  isActiveLicense,
} from "../licenses/groupLicenses.ts";
import { getLicenseKind, type LicenseKind } from "../licenses/licenseKinds.ts";
import type { GroupId, GroupLicenseId, ServerUserId } from "../types/ids.ts";
import { groupAiUsage } from "./aiJobs.ts";

/** How long a running job may go without a step before it stops counting as active. */
export const AI_JOB_IDLE_MS = 10 * 60 * 1000;

export type AiJobAdmission =
  | {
      ok: true;
      server_user_id: ServerUserId;
      license: GroupLicense;
      kind: LicenseKind;
    }
  | { ok: false; reason: "unlicensed" | "over_limit"; message: string };

const UNLICENSED =
  "Server AI on this server needs a license. Ask for one in your profile's server settings.";

/** Which limit of `kind` a group is past, in words; `undefined` when none. */
async function limitReached(
  q: Queryable,
  groupId: GroupId,
  kind: LicenseKind,
  now: number,
  forNewJob: boolean,
): Promise<string | undefined> {
  const usage = await groupAiUsage(q, groupId, now, now - AI_JOB_IDLE_MS);
  if (kind.max_tokens_per_month !== null && usage.tokens >= kind.max_tokens_per_month) {
    return `This month's ${kind.max_tokens_per_month.toLocaleString("en-US")} tokens are used up.`;
  }
  if (!forNewJob) return undefined;
  if (kind.max_jobs_per_month !== null && usage.jobs >= kind.max_jobs_per_month) {
    return `This month's ${kind.max_jobs_per_month.toLocaleString("en-US")} AI jobs are used up.`;
  }
  if (kind.max_concurrent_jobs !== null && usage.active >= kind.max_concurrent_jobs) {
    return `At most ${kind.max_concurrent_jobs} AI jobs may run at once. Wait for one to finish.`;
  }
  return undefined;
}

/**
 * Whether a book user may start an AI job now, and under which license: a running license of a
 * group their server user is in (`groupId` when given, else the first by group name), with a
 * limit left.
 */
export async function admitAiJob(
  q: Queryable,
  bookUserId: BookUserId,
  groupId: GroupId | undefined,
  now: number,
): Promise<AiJobAdmission> {
  const row = await getBookUser(q, bookUserId);
  const serverUserId = row?.server_user_id ?? null;
  if (serverUserId === null) return { ok: false, reason: "unlicensed", message: UNLICENSED };
  const licenses = (await activeLicensesOf(q, serverUserId, now)).filter(
    (license) => groupId === undefined || license.group_id === groupId,
  );
  let reached: string | undefined;
  for (const license of licenses) {
    const kind = await getLicenseKind(q, license.license_kind_id);
    if (kind === undefined) continue;
    reached = await limitReached(q, license.group_id, kind, now, true);
    if (reached === undefined) return { ok: true, server_user_id: serverUserId, license, kind };
  }
  return reached === undefined
    ? { ok: false, reason: "unlicensed", message: UNLICENSED }
    : { ok: false, reason: "over_limit", message: reached };
}

/**
 * Why a job may not take another step under its license (it has ended, or its group's tokens are
 * used up), or `undefined` when it may.
 */
export async function stepRefusal(
  q: Queryable,
  job: { license_id: GroupLicenseId | null },
  now: number,
): Promise<{ reason: "unlicensed" | "over_limit"; message: string } | undefined> {
  const license = job.license_id === null ? undefined : await getGroupLicense(q, job.license_id);
  if (license === undefined || !isActiveLicense(license, now)) {
    return { reason: "unlicensed", message: "The license this AI job ran under has ended." };
  }
  const kind = await getLicenseKind(q, license.license_kind_id);
  if (kind === undefined) return { reason: "unlicensed", message: UNLICENSED };
  const reached = await limitReached(q, license.group_id, kind, now, false);
  return reached === undefined ? undefined : { reason: "over_limit", message: reached };
}
