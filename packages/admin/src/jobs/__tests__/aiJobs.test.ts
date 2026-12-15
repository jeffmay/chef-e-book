import { AiJobState, BookUserId, fixedId } from "@recipe-book/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkBookUser, recordBookUserSeen } from "../../bookUsers/bookUserRepository.ts";
import { assignLicense, endLicense } from "../../licenses/groupLicenses.ts";
import { createLicenseKind, UNLIMITED_LICENSE_KIND } from "../../licenses/licenseKinds.ts";
import { addGroupMember, createGroup } from "../../serverUsers/groups.ts";
import { insertServerUser, type ServerUser } from "../../serverUsers/serverUserRepository.ts";
import { staleView } from "../../testing/staleView.ts";
import { migratedTestDb, type TestDb } from "../../testing/testDb.ts";
import type { GroupId, GroupLicenseId, LicenseKindId } from "../../types/ids.ts";
import { admitAiJob, AI_JOB_IDLE_MS, stepRefusal } from "../admitAiJob.ts";
import {
  aiJobSteps,
  createAiJob,
  deleteAiJobResults,
  finishAiJobStep,
  getAiJob,
  groupAiUsage,
  listAiJobs,
  monthStart,
  AiJobEvent,
  applyAiJobEvent,
  nextAiJobState,
  startAiJobStep,
  sweepAiJobs,
} from "../aiJobs.ts";

const ADA = fixedId(BookUserId, "ada");
const BOB = fixedId(BookUserId, "bob");
/** 2027-01-15, the middle of a month. */
const NOW = Date.UTC(2027, 0, 15);
const DAY = 24 * 60 * 60 * 1000;

describe("AI jobs", () => {
  let test: TestDb;
  let ada: ServerUser;
  let family: GroupId;
  let license: GroupLicenseId;

  beforeEach(async () => {
    test = await migratedTestDb();
    ada = await insertServerUser(test.db, { username: "ada" }, 1);
    await recordBookUserSeen(test.db, { id: ADA, username: "ada" }, 1);
    await recordBookUserSeen(test.db, { id: BOB, username: "bob" }, 1);
    await linkBookUser(test.db, ADA, ada.id, "license", 1);
    const group = await createGroup(test.db, "family", undefined, 1);
    if (group === undefined) throw new Error("No group");
    family = group.id;
    await addGroupMember(test.db, family, ada.id, undefined, 1);
    license = await assignLicense(test.db, {
      group_id: family,
      license_kind_id: UNLIMITED_LICENSE_KIND,
      starts_at: 1,
    });
  });

  afterEach(() => test.dispose());

  function newJob(at = NOW, bookUser: BookUserId = ADA) {
    return createAiJob(
      test.db,
      {
        kind: "organize_ingredients",
        book_user_id: bookUser,
        server_user_id: bookUser === ADA ? ada.id : undefined,
        group_id: bookUser === ADA ? family : undefined,
        license_id: bookUser === ADA ? license : undefined,
        book_id: "book-1",
        book_name: "Family recipes",
        model: "gemma4",
      },
      at,
    );
  }

  async function step(jobId: Awaited<ReturnType<typeof newJob>>, at: number, tokens = 10) {
    const stepId = await startAiJobStep(
      test.db,
      { job_id: jobId, model: "gemma4", system: "Be brief.", prompt: "Organize these." },
      at,
    );
    await finishAiJobStep(
      test.db,
      jobId,
      stepId,
      { answer: "{}", total_ms: 1234.5, load_ms: 10, prompt_tokens: tokens, answer_tokens: 2 },
      at + 1,
    );
    return stepId;
  }

  it("records a job's steps and adds up what they used", async () => {
    const jobId = await newJob();
    await step(jobId, NOW + 10);
    await step(jobId, NOW + 20, 30);

    const job = await getAiJob(test.db, jobId);
    expect(job).toMatchObject({
      book_username: "ada",
      server_username: "ada",
      group_name: "family",
      state: "running",
      prompt_tokens: 40,
      answer_tokens: 4,
      step_count: 2,
      updated_at: NOW + 21,
    });
    const steps = await aiJobSteps(test.db, jobId);
    expect(steps.map((s) => s.prompt_tokens)).toEqual([10, 30]);
    expect(steps[0]).toMatchObject({
      system: "Be brief.",
      prompt: "Organize these.",
      answer: "{}",
      total_ms: 1235,
      load_ms: 10,
      finished_at: NOW + 11,
    });
  });

  it("lists jobs newest first, filtered", async () => {
    const first = await newJob(NOW);
    const second = await newJob(NOW + 1, BOB);
    await applyAiJobEvent(test.db, first, "finish", NOW + 2);

    expect((await listAiJobs(test.db)).map((job) => job.id)).toEqual([second, first]);
    expect((await listAiJobs(test.db, { state: "done" })).map((job) => job.id)).toEqual([first]);
    expect((await listAiJobs(test.db, { group_id: family })).map((job) => job.id)).toEqual([first]);
    expect((await listAiJobs(test.db, { book_user_id: BOB })).map((job) => job.id)).toEqual([
      second,
    ]);
    expect(await listAiJobs(test.db, { kind: "interpret_instructions" })).toEqual([]);
  });

  it("pauses, resumes and stops, and never moves a finished job", async () => {
    const jobId = await newJob();

    expect(await applyAiJobEvent(test.db, jobId, "resume", NOW)).toBe(false);
    expect(await applyAiJobEvent(test.db, jobId, "pause", NOW)).toBe(true);
    expect(await applyAiJobEvent(test.db, jobId, "pause", NOW)).toBe(false);
    expect(await applyAiJobEvent(test.db, jobId, "resume", NOW)).toBe(true);
    expect(await applyAiJobEvent(test.db, jobId, "stop", NOW)).toBe(true);
    expect(await applyAiJobEvent(test.db, jobId, "resume", NOW)).toBe(false);
    expect(await applyAiJobEvent(test.db, jobId, "finish", NOW)).toBe(false);
    expect((await getAiJob(test.db, jobId))?.state).toBe("stopped");
  });

  it("moves between states only as its transition table says", () => {
    const moves = AiJobState.values.map((state) => [
      state,
      Object.fromEntries(AiJobEvent.values.map((event) => [event, nextAiJobState(state, event)])),
    ]);
    expect(Object.fromEntries(moves)).toEqual({
      running: {
        pause: "paused",
        resume: undefined,
        stop: "stopped",
        finish: "done",
        fail: "failed",
      },
      paused: {
        pause: undefined,
        resume: "running",
        stop: "stopped",
        finish: "done",
        fail: "failed",
      },
      stopped: {
        pause: undefined,
        resume: undefined,
        stop: undefined,
        finish: undefined,
        fail: undefined,
      },
      done: {
        pause: undefined,
        resume: undefined,
        stop: undefined,
        finish: undefined,
        fail: undefined,
      },
      failed: {
        pause: undefined,
        resume: undefined,
        stop: undefined,
        finish: undefined,
        fail: undefined,
      },
    });
  });

  it("deletes prompts and answers but keeps what was used, even for a step still running", async () => {
    const jobId = await newJob();
    await step(jobId, NOW);
    const running = await startAiJobStep(
      test.db,
      { job_id: jobId, model: "gemma4", system: "s", prompt: "p" },
      NOW + 5,
    );

    expect(await deleteAiJobResults(test.db, jobId, NOW + 6)).toBe(true);
    await finishAiJobStep(
      test.db,
      jobId,
      running,
      { answer: "late", prompt_tokens: 5, answer_tokens: 1 },
      NOW + 7,
    );

    const steps = await aiJobSteps(test.db, jobId);
    expect(steps.map((s) => [s.system, s.prompt, s.answer])).toEqual([
      [null, null, null],
      [null, null, null],
    ]);
    expect(await getAiJob(test.db, jobId)).toMatchObject({
      results_deleted_at: NOW + 6,
      prompt_tokens: 15,
    });
  });

  it("counts a group's jobs and tokens this month, and its active jobs", async () => {
    const lastMonth = await newJob(Date.UTC(2026, 11, 31));
    await step(lastMonth, Date.UTC(2026, 11, 31), 1000);
    await applyAiJobEvent(test.db, lastMonth, "finish", Date.UTC(2026, 11, 31));
    const active = await newJob(NOW - 60_000);
    await step(active, NOW - 60_000, 50);
    const abandoned = await newJob(NOW - AI_JOB_IDLE_MS - 1);

    expect(monthStart(NOW)).toBe(Date.UTC(2027, 0, 1));
    expect(await groupAiUsage(test.db, family, NOW, NOW - AI_JOB_IDLE_MS)).toEqual({
      jobs: 2,
      tokens: 52,
      active: 1,
    });
    expect(abandoned).toBeDefined();
  });

  it("sweeps: finishes idle jobs and clears old results", async () => {
    const old = await newJob(NOW - 40 * DAY);
    await step(old, NOW - 40 * DAY);
    const idle = await newJob(NOW - 2 * AI_JOB_IDLE_MS);
    const fresh = await newJob(NOW);
    await step(fresh, NOW);
    const stopped = await newJob(NOW - 2 * AI_JOB_IDLE_MS);
    await applyAiJobEvent(test.db, stopped, "stop", NOW - 2 * AI_JOB_IDLE_MS);

    expect(
      await sweepAiJobs(test.db, NOW, {
        idleBefore: NOW - AI_JOB_IDLE_MS,
        resultsBefore: NOW - 30 * DAY,
      }),
    ).toEqual({ finished: 2, cleared: 1 });

    expect((await getAiJob(test.db, idle))?.state).toBe("done");
    expect((await getAiJob(test.db, fresh))?.state).toBe("running");
    expect((await getAiJob(test.db, stopped))?.state).toBe("stopped");
    expect((await aiJobSteps(test.db, old))[0]?.prompt).toBeNull();
    expect((await aiJobSteps(test.db, fresh))[0]?.prompt).toBe("Organize these.");
  });

  describe("admitting a job", () => {
    async function limitedKind(fields: {
      max_jobs_per_month?: number;
      max_tokens_per_month?: number;
      max_concurrent_jobs?: number;
    }): Promise<LicenseKindId> {
      const kind = await createLicenseKind(
        test.db,
        {
          name: "small",
          description: "",
          max_jobs_per_month: fields.max_jobs_per_month ?? null,
          max_tokens_per_month: fields.max_tokens_per_month ?? null,
          max_concurrent_jobs: fields.max_concurrent_jobs ?? null,
        },
        1,
      );
      if (kind === undefined) throw new Error("No kind");
      await endLicense(test.db, license, 2);
      license = await assignLicense(test.db, {
        group_id: family,
        license_kind_id: kind.id,
        starts_at: 3,
      });
      return kind.id;
    }

    it("admits a licensed book user under their group's license", async () => {
      const admission = await admitAiJob(test.db, ADA, undefined, NOW);

      expect(admission).toMatchObject({ ok: true, server_user_id: ada.id });
      expect(admission.ok && admission.license.id).toBe(license);
      expect(admission.ok && admission.kind.name).toBe("unlimited");
    });

    it("refuses an unlinked book user, and a group without a license", async () => {
      expect(await admitAiJob(test.db, BOB, undefined, NOW)).toMatchObject({
        ok: false,
        reason: "unlicensed",
      });
      const other = await createGroup(test.db, "other", undefined, 1);
      if (other === undefined) throw new Error("No group");
      expect(await admitAiJob(test.db, ADA, other.id, NOW)).toMatchObject({
        ok: false,
        reason: "unlicensed",
      });
    });

    it("refuses past each limit", async () => {
      await limitedKind({ max_jobs_per_month: 1 });
      await newJob(NOW - 2 * AI_JOB_IDLE_MS);
      expect(await admitAiJob(test.db, ADA, undefined, NOW)).toMatchObject({
        ok: false,
        reason: "over_limit",
        message: expect.stringContaining("1 AI jobs"),
      });
    });

    it("refuses while too many jobs run, and once the tokens are used up", async () => {
      await limitedKind({ max_concurrent_jobs: 1, max_tokens_per_month: 100 });
      const running = await newJob(NOW - 1000);
      expect(await admitAiJob(test.db, ADA, undefined, NOW)).toMatchObject({
        reason: "over_limit",
        message: expect.stringContaining("at once"),
      });
      expect(await stepRefusal(test.db, { license_id: license }, NOW)).toBeUndefined();

      await step(running, NOW - 500, 98);
      await applyAiJobEvent(test.db, running, "finish", NOW);
      expect(await admitAiJob(test.db, ADA, undefined, NOW)).toMatchObject({
        reason: "over_limit",
        message: expect.stringContaining("tokens"),
      });
      expect(await stepRefusal(test.db, { license_id: license }, NOW)).toMatchObject({
        reason: "over_limit",
      });
    });

    it("locks the group before counting, so jobs started at once take its last slot once", async () => {
      await limitedKind({ max_concurrent_jobs: 1 });
      const watched = staleView(test.db, /^$/);
      const admitted = await Promise.all(
        [0, 1, 2].map(() =>
          watched.transaction(async (tx) => {
            const admission = await admitAiJob(tx, ADA, undefined, NOW);
            if (!admission.ok) return false;
            await createAiJob(
              tx,
              {
                kind: "organize_ingredients",
                book_user_id: ADA,
                server_user_id: admission.server_user_id,
                group_id: admission.license.group_id,
                license_id: admission.license.id,
                book_id: "book-1",
                model: "gemma4",
              },
              NOW,
            );
            return true;
          }),
        ),
      );

      // Each holds the group's lock before it counts, so the later ones see the first's job
      const lock = watched.sql.findIndex((sql) => /pg_advisory_xact_lock/.test(sql));
      const count = watched.sql.findIndex((sql) => /FROM ai_jobs WHERE group_id/.test(sql));
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(lock).toBeLessThan(count);
      expect(admitted.filter(Boolean)).toHaveLength(1);
    });

    it("refuses a step once the job's license has ended", async () => {
      expect(await stepRefusal(test.db, { license_id: license }, NOW)).toBeUndefined();
      await endLicense(test.db, license, NOW);
      expect(await stepRefusal(test.db, { license_id: license }, NOW + 1)).toMatchObject({
        reason: "unlicensed",
      });
      expect(await stepRefusal(test.db, { license_id: null }, NOW)).toMatchObject({
        reason: "unlicensed",
      });
    });
  });
});
