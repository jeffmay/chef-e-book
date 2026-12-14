import { fixedId, ServerUrl, UserId } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { fakeUserServer } from "./fakeUserServer.ts";

const ADA = fixedId(UserId, "ada");
const BOB = fixedId(UserId, "bob");
const SERVER = ServerUrl.type.assert("https://sync.example.com");
const ORGANIZE = { items: [] };

function fake() {
  const server = fakeUserServer(SERVER);
  server.state.session = ADA;
  return server;
}

describe("the fake server's AI", () => {
  it("needs a license and a job, by default", async () => {
    const server = fake();

    expect(await server.api.aiStatus()).toMatchObject({
      ok: true,
      value: { available: true, jobs: true, license_required: true },
    });
    expect(
      await server.api.startAiJob({ kind: "organize_ingredients", book_id: "b" }),
    ).toMatchObject({ ok: false, status: 403, reason: "unlicensed" });
    expect(await server.api.organizeIngredients(ORGANIZE)).toMatchObject({
      reason: "unlicensed",
    });

    server.grantLicense(ADA, "ada");
    const started = await server.api.startAiJob({ kind: "organize_ingredients", book_id: "b" });
    if (!started.ok) throw new Error(started.error);
    expect(started.value).toMatchObject({ group_name: "ada", license_name: "unlimited" });
    const step = { ...ORGANIZE, job_id: started.value.job_id };
    expect(await server.api.organizeIngredients(step)).toEqual({
      ok: true,
      value: { suggestions: [] },
    });
    expect(server.ai.jobs.get(started.value.job_id)?.steps).toBe(1);
  });

  it("refuses steps while paused, after a stop, and of someone else's job", async () => {
    const server = fake();
    server.grantLicense(ADA, "ada");
    const started = await server.api.startAiJob({ kind: "organize_ingredients", book_id: "b" });
    if (!started.ok) throw new Error(started.error);
    const { job_id } = started.value;
    const step = () => server.api.organizeIngredients({ ...ORGANIZE, job_id });

    server.ai.pause(job_id);
    expect(await step()).toMatchObject({ status: 409, reason: "paused" });
    server.ai.resume(job_id);
    expect((await step()).ok).toBe(true);

    server.state.session = BOB;
    expect(await step()).toMatchObject({ ok: false, status: 404 });
    server.state.session = ADA;

    server.ai.stop(job_id);
    expect(await step()).toMatchObject({ status: 409, reason: "stopped" });
    expect(await server.api.finishAiJob(job_id)).toEqual({ ok: true, value: null });
    expect(server.ai.jobs.get(job_id)?.state).toBe("stopped");
  });

  it("runs steps without a job where no license is needed, and says when the model is down", async () => {
    const server = fake();
    server.ai.settings.license_required = false;

    expect((await server.api.organizeIngredients(ORGANIZE)).ok).toBe(true);
    server.ai.settings.available = false;
    expect(await server.api.organizeIngredients(ORGANIZE)).toMatchObject({
      reason: "unavailable",
    });
    expect(await server.api.aiStatus()).toMatchObject({ value: { available: false } });
  });
});
