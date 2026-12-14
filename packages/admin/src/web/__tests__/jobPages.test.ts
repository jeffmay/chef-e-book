import { BookUserId, Companion, fixedId } from "@recipe-book/shared";
import { type } from "arktype";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRows } from "../../db/rows.ts";
import { recordBookUserSeen } from "../../bookUsers/bookUserRepository.ts";
import type { AiJobControl } from "../../jobs/aiJobControl.ts";
import {
  aiJobSteps,
  createAiJob,
  finishAiJobStep,
  getAiJob,
  startAiJobStep,
} from "../../jobs/aiJobs.ts";
import { addGroupMember, createGroup } from "../../serverUsers/groups.ts";
import { insertServerUser } from "../../serverUsers/serverUserRepository.ts";
import { consoleKit, type ConsoleKit } from "../../testing/consoleKit.ts";
import type { AiJobId, GroupId } from "../../types/ids.ts";

const ADA = fixedId(BookUserId, "ada");
const BOB = fixedId(BookUserId, "bob");
const Action = Companion("Action", type({ action: "string" }));

describe("the AI job pages", () => {
  let kit: ConsoleKit;
  let family: GroupId;
  let adaJob: AiJobId;
  let bobJob: AiJobId;
  const stopped: string[] = [];

  beforeEach(async () => {
    stopped.length = 0;
    const jobControl: AiJobControl = {
      model: "gemma4",
      stop: (id) => {
        stopped.push(id);
      },
      loadedModels: async () => [
        {
          name: "gemma4:latest",
          size_bytes: 9_600_000_000,
          vram_bytes: 9_600_000_000,
          expires_at: "2027-01-01T00:05:00Z",
        },
      ],
    };
    kit = await consoleKit({ jobControl });
    const group = await createGroup(kit.db, "Family", undefined, 1);
    if (group === undefined) throw new Error("No group");
    family = group.id;
    await kit.makeAdmin("root", ["owner/*"], { bootstrap: true });
    await kit.makeAdmin("carol", [`manager/group:${family}`], { groups: [family] });
    await kit.makeAdmin("max", [`maintainer/group:${family}`], { groups: [family] });
    await kit.makeAdmin("mo", [`monitor/group:${family}`], { groups: [family] });
    const ada = (await insertServerUser(kit.db, { username: "ada" }, 1)).id;
    await addGroupMember(kit.db, family, ada, undefined, 1);
    await recordBookUserSeen(kit.db, { id: ADA, username: "ada" }, 1);
    await recordBookUserSeen(kit.db, { id: BOB, username: "bob" }, 1);
    adaJob = await createAiJob(
      kit.db,
      {
        kind: "organize_ingredients",
        book_user_id: ADA,
        server_user_id: ada,
        group_id: family,
        book_id: "book-1",
        book_name: "Ada's book",
        model: "gemma4",
      },
      kit.now(),
    );
    const step = await startAiJobStep(
      kit.db,
      { job_id: adaJob, model: "gemma4", system: "Sort <these>.", prompt: "1. Cheddar" },
      kit.now(),
    );
    await finishAiJobStep(
      kit.db,
      adaJob,
      step,
      {
        answer: '{"answers":[]}',
        total_ms: 2500,
        load_ms: 900,
        prompt_tokens: 321,
        answer_tokens: 12,
      },
      kit.now(),
    );
    // Unlicensed: no group, so only grants over everything reach it
    bobJob = await createAiJob(
      kit.db,
      {
        kind: "interpret_instructions",
        book_user_id: BOB,
        book_id: "book-2",
        model: "gemma4",
      },
      kit.now(),
    );
  });

  afterEach(() => kit.dispose());

  it("lists the jobs an admin's grants reach, with the loaded models", async () => {
    const root = await kit.login("root");
    const mo = await kit.login("mo");

    const all = await root.get("/jobs").expect(200);
    expect(all.text).toContain("gemma4:latest");
    expect(all.text).toContain("9.6 GB");
    expect(all.text).toContain(`/jobs/${adaJob}`);
    expect(all.text).toContain(`/jobs/${bobJob}`);

    const theirs = await mo.get("/jobs").expect(200);
    expect(theirs.text).toContain(`/jobs/${adaJob}`);
    expect(theirs.text).not.toContain(`/jobs/${bobJob}`);
    await mo.get(`/jobs/${bobJob}`).expect(404);

    const filtered = await root.get("/jobs?kind=interpret_instructions").expect(200);
    expect(filtered.text).not.toContain(`/jobs/${adaJob}`);
    expect(filtered.text).toContain(`/jobs/${bobJob}`);
  });

  it("shows a job's steps, with their prompts escaped", async () => {
    const mo = await kit.login("mo");

    const page = await mo.get(`/jobs/${adaJob}`).expect(200);

    expect(page.text).toContain("Sort &lt;these&gt;.");
    expect(page.text).toContain("2.5 s");
    expect(page.text).toContain("load 0.9 s");
    expect(page.text).toContain("321 / 12");
    // A monitor cannot control it
    expect(page.text).not.toContain(`/jobs/${adaJob}/pause`);
    await mo.post(`/jobs/${adaJob}/pause`).expect(403);
  });

  it("lets a maintainer pause, resume and stop a job, stopping its step in flight", async () => {
    const max = await kit.login("max");

    expect((await max.get(`/jobs/${adaJob}`)).text).toContain(`/jobs/${adaJob}/pause`);
    await max.post(`/jobs/${adaJob}/pause`).expect(303);
    expect((await getAiJob(kit.db, adaJob))?.state).toBe("paused");
    expect((await max.get(`/jobs/${adaJob}`)).text).toContain(`/jobs/${adaJob}/resume`);
    await max.post(`/jobs/${adaJob}/resume`).expect(303);
    expect((await getAiJob(kit.db, adaJob))?.state).toBe("running");
    expect(stopped).toEqual([]);

    await max.post(`/jobs/${adaJob}/stop`).expect(303);
    expect((await getAiJob(kit.db, adaJob))?.state).toBe("stopped");
    expect(stopped).toEqual([adaJob]);
    // A stopped job offers no control, and is never started again
    expect((await max.get(`/jobs/${adaJob}`)).text).not.toContain(`/jobs/${adaJob}/resume`);
    await max.post(`/jobs/${adaJob}/resume`).expect(303);
    expect((await getAiJob(kit.db, adaJob))?.state).toBe("stopped");

    const audit = await kit.db.query(
      "SELECT action FROM audit_log WHERE target_id = $1 ORDER BY id",
      [adaJob],
    );
    expect(readRows(Action, audit.rows).map((row) => row.action)).toEqual([
      "ai_job_paused",
      "ai_job_resumed",
      "ai_job_stopped",
    ]);
  });

  it("lets a manager delete a job's results, once ticked", async () => {
    const max = await kit.login("max");
    const carol = await kit.login("carol");

    await max.post(`/jobs/${adaJob}/delete-results`, { confirm: "yes" }).expect(403);
    await carol.post(`/jobs/${adaJob}/delete-results`).expect(400);
    expect((await aiJobSteps(kit.db, adaJob))[0]?.prompt).toBe("1. Cheddar");

    await carol.post(`/jobs/${adaJob}/delete-results`, { confirm: "yes" }).expect(303);

    const steps = await aiJobSteps(kit.db, adaJob);
    expect(steps[0]).toMatchObject({
      prompt: null,
      system: null,
      answer: null,
      prompt_tokens: 321,
    });
    const page = await carol.get(`/jobs/${adaJob}`).expect(200);
    expect(page.text).toContain("Prompts and answers were deleted");
    expect(page.text).not.toContain("1. Cheddar");
  });
});
