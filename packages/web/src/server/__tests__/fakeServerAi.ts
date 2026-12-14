import type {
  AiFailureReason,
  AiJobKind,
  AiJobState,
  ApiResult,
  InterpretInstructionsRequest,
  InterpretInstructionsResponse,
  LicenseSummary,
  OrganizeIngredientsRequest,
  OrganizeIngredientsResponse,
  UserId,
  UserServerApi,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";

const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });
const refuse = (status: number, error: string, reason: AiFailureReason): ApiResult<never> => ({
  ok: false,
  status,
  error,
  reason,
});

type ServerAiMethods = Pick<
  UserServerApi,
  "aiStatus" | "startAiJob" | "finishAiJob" | "organizeIngredients" | "interpretInstructions"
>;

export type FakeAiJob = {
  id: string;
  owner: UserId;
  kind: AiJobKind;
  book_id: string;
  book_name?: string | undefined;
  state: AiJobState;
  steps: number;
};

/** What the fake's model answers; a test may swap either, or make it fail. */
export type FakeAiAnswers = {
  organize: (
    request: ReadonlyDeep<OrganizeIngredientsRequest>,
  ) => ApiResult<OrganizeIngredientsResponse>;
  interpret: (
    request: ReadonlyDeep<InterpretInstructionsRequest>,
  ) => ApiResult<InterpretInstructionsResponse>;
};

/**
 * The `/ai` endpoints of the fake server, by the real one's rules: with `license_required` a job
 * needs a running license and a step needs a job; a step of someone else's job is 404, of a
 * paused one 409 `paused`, of an ended one 409 `stopped`. Tests play the admin with `pause`,
 * `resume` and `stop`, and the model with `answers`.
 */
export function fakeServerAi(options: {
  guard: <T>(run: () => ApiResult<T>) => Promise<ApiResult<T>>;
  authed: <T>(run: (userId: UserId) => ApiResult<T>) => Promise<ApiResult<T>>;
  licensesOf: (userId: UserId) => readonly LicenseSummary[];
}) {
  const { guard, authed, licensesOf } = options;
  const settings = { available: true, license_required: true };
  const answers: FakeAiAnswers = {
    organize: () => ok({ suggestions: [] }),
    interpret: (request) =>
      ok({ blocks: request.blocks.map((block) => ({ id: block.id, steps: [] })) }),
  };
  const jobs = new Map<string, FakeAiJob>();
  let count = 0;

  /** Runs `answer` as a step of `jobId` for `userId`, by the rules above. */
  function step<T>(
    userId: UserId,
    jobId: string | undefined,
    answer: () => ApiResult<T>,
  ): ApiResult<T> {
    if (!settings.available) return refuse(503, "Ollama is not reachable.", "unavailable");
    if (jobId === undefined) {
      return settings.license_required
        ? refuse(403, "Server AI here needs a license and a job.", "unlicensed")
        : answer();
    }
    const job = jobs.get(jobId);
    if (job === undefined || job.owner !== userId) {
      return { ok: false, status: 404, error: "You have no such AI job here." };
    }
    if (job.state === "paused") return refuse(409, "An admin paused this AI job.", "paused");
    if (job.state !== "running") return refuse(409, "An admin stopped this AI job.", "stopped");
    job.steps++;
    return answer();
  }

  const setState = (jobId: string, state: AiJobState) => {
    const job = jobs.get(jobId);
    if (job === undefined) throw new Error(`No AI job ${jobId}`);
    job.state = state;
  };

  const methods: ServerAiMethods = {
    aiStatus: () =>
      guard(() =>
        ok(
          settings.available
            ? {
                available: true,
                engine: "ollama",
                model: "fake",
                jobs: true,
                license_required: settings.license_required,
              }
            : { available: false, engine: "ollama", reason: "Ollama is not reachable." },
        ),
      ),
    startAiJob: (request) =>
      authed((userId) => {
        const [license] = licensesOf(userId);
        if (license === undefined && settings.license_required) {
          return refuse(403, "Server AI here needs a license.", "unlicensed");
        }
        const id = `job-${++count}`.padStart(12, "-");
        jobs.set(id, {
          id,
          owner: userId,
          kind: request.kind,
          book_id: request.book_id,
          book_name: request.book_name,
          state: "running",
          steps: 0,
        });
        return ok({
          job_id: id,
          group_name: license?.group_name ?? null,
          license_name: license?.kind_name ?? null,
        });
      }),
    finishAiJob: (jobId, request = {}) =>
      authed((userId) => {
        const job = jobs.get(jobId);
        if (job === undefined || job.owner !== userId) {
          return { ok: false, status: 404, error: "You have no such AI job here." };
        }
        if (job.state === "running" || job.state === "paused") {
          job.state = request.failed === true ? "failed" : "done";
        }
        return ok(null);
      }),
    organizeIngredients: (request) =>
      authed((userId) => step(userId, request.job_id, () => answers.organize(request))),
    interpretInstructions: (request) =>
      authed((userId) => step(userId, request.job_id, () => answers.interpret(request))),
  };

  return {
    methods,
    /** Whether the model runs, and whether jobs need a license. */
    settings,
    answers,
    jobs,
    pause: (jobId: string) => setState(jobId, "paused"),
    resume: (jobId: string) => setState(jobId, "running"),
    stop: (jobId: string) => setState(jobId, "stopped"),
  };
}
