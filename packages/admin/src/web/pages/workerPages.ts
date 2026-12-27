import { Companion, NudgeUrl } from "@recipe-book/shared";
import { type } from "arktype";
import { recordAudit } from "../../audit/auditLog.ts";
import { can } from "../../permissions/permissions.ts";
import { AiWorkerId } from "../../types/ids.ts";
import { WORKER_STALE_MS } from "../../workers/aiRequests.ts";
import {
  type AiWorker,
  type AiWorkerFields,
  createAiWorker,
  DEFAULT_WAKE_TIMEOUT_SECONDS,
  getAiWorker,
  listAiWorkers,
  markStaleWorkersDown,
  rotateAiWorkerSecret,
  setAiWorkerDisabled,
  updateAiWorker,
} from "../../workers/aiWorkers.ts";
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
import { type AdminRequest, type AdminResponse, adminRouter, type AdminRouter } from "../http.ts";
import { formatTime, notFound, refused, sessionOf } from "./common.ts";

/** Model names typed as a list: separated by commas or lines, each once, at least one. */
const ModelList = type("string")
  .pipe((text) => [
    ...new Set(
      text
        .split(/[,\n]/)
        .map((name) => name.trim())
        .filter((name) => name !== ""),
    ),
  ])
  .to("string[] >= 1");

const WorkerForm = Companion(
  "WorkerForm",
  type({
    name: type("string.trim").to("0 < string <= 64"),
    models: ModelList,
    max_concurrency: type("string.integer.parse").to("1 <= number.integer <= 64"),
    "nudge_url?": type("string.trim").to(type("''").or(NudgeUrl)),
    "priority?": type("string.integer.parse").to("1 <= number.integer <= 1000"),
    "can_wake?": "'yes'",
    "wake_timeout_seconds?": type("string.integer.parse").to("5 <= number.integer <= 600"),
  }),
);

const GLOBAL = { kind: "global" } as const;

/** The fields of a worker form, filled with `worker` when editing one. */
function workerFields(prefix: string, worker?: AiWorker): SafeHtml {
  return html`<div class="admin-form__field">
      <label for="${prefix}-name" class="field-required">Name</label>
      <input
        id="${prefix}-name"
        name="name"
        maxlength="64"
        required
        value="${worker?.name ?? ""}"
      />
    </div>
    <div class="admin-form__field">
      <label for="${prefix}-models" class="field-required"
        >Models it can run (comma separated)</label
      >
      <input
        id="${prefix}-models"
        name="models"
        required
        value="${worker?.models.join(", ") ?? ""}"
      />
    </div>
    <div class="admin-form__field">
      <label for="${prefix}-max-concurrency" class="field-required">Requests at once</label>
      <input
        id="${prefix}-max-concurrency"
        name="max_concurrency"
        inputmode="numeric"
        pattern="[0-9]*"
        required
        value="${worker?.max_concurrency ?? 1}"
      />
    </div>
    <div class="admin-form__field">
      <label for="${prefix}-priority">Priority (1 is given work first)</label>
      <input
        id="${prefix}-priority"
        name="priority"
        inputmode="numeric"
        pattern="[0-9]*"
        value="${worker?.priority ?? 1}"
      />
    </div>
    <div class="admin-form__field">
      <label for="${prefix}-nudge-url"
        >Nudge address (so it need not ask for work while idle)</label
      >
      <input
        id="${prefix}-nudge-url"
        name="nudge_url"
        type="url"
        value="${worker?.nudge_url ?? ""}"
      />
    </div>
    <div>
      <input
        type="checkbox"
        id="${prefix}-can-wake"
        name="can_wake"
        value="yes"
        ${worker?.can_wake === true ? html`checked` : ""}
      />
      <label for="${prefix}-can-wake" class="admin-inline-label"
        >Wake its machine when there is work (the nudge address is a wake relay)</label
      >
    </div>
    <div class="admin-form__field">
      <label for="${prefix}-wake-timeout">Seconds to wait for it to wake</label>
      <input
        id="${prefix}-wake-timeout"
        name="wake_timeout_seconds"
        inputmode="numeric"
        pattern="[0-9]*"
        value="${worker?.wake_timeout_seconds ?? DEFAULT_WAKE_TIMEOUT_SECONDS}"
      />
    </div>`;
}

function statusTag(worker: AiWorker, at: number): SafeHtml {
  if (worker.disabled_at !== null)
    return html`<span class="admin-tag admin-tag--solid">disabled</span>`;
  if (worker.status === "up") return html`<span class="admin-tag">up</span>`;
  if (
    worker.waking_since !== null &&
    worker.waking_since + worker.wake_timeout_seconds * 1000 >= at
  )
    return html`<span class="admin-tag">waking</span>`;
  if (worker.asleep_since !== null) return html`<span class="admin-tag">asleep</span>`;
  if (worker.unreachable_since !== null)
    return html`<span class="admin-tag admin-tag--solid">unreachable</span>`;
  // Quiet as it should be: it sends nothing until it is nudged
  if (worker.nudge_url !== null && worker.last_heartbeat_at !== null)
    return html`<span class="admin-tag">idle</span>`;
  return html`<span class="admin-tag admin-tag--solid">down</span>`;
}

/** The page shown after making or rotating a secret: the only time it is ever shown. */
function secretPage(context: AdminContext, worker: AiWorker, secret: string, intro: string) {
  return page(
    { title: worker.name, session: sessionOf(context), current: "workers" },
    html`<p>${intro}</p>
      <p class="admin-notice">
        Give the worker this secret. It is not shown again, and anyone who has it can read the
        prompts and answers of every AI job:
        <br /><span class="admin-code">${secret}</span>
      </p>
      <p><a class="admin-button" href="/workers/${worker.id}">Back to ${worker.name}</a></p>`,
  );
}

/** `/workers`: the AI workers that pull requests from the queue, and their secrets. */
export function createWorkerPagesRouter(deps: AdminAppDependencies): AdminRouter {
  const router = adminRouter();
  const now = deps.now ?? Date.now;

  async function loadWorker(req: AdminRequest, res: AdminResponse) {
    const id = AiWorkerId.type(req.params["id"]);
    const worker = id instanceof type.errors ? undefined : await getAiWorker(deps.db, id);
    if (worker === undefined) notFound(res, "AI worker", "There is no such AI worker.");
    return worker;
  }

  function readWorkerForm(req: AdminRequest, res: AdminResponse): AiWorkerFields | undefined {
    const form = readForm(req, res, WorkerForm);
    if (form === undefined) return undefined;
    return {
      name: form.name,
      models: form.models,
      max_concurrency: form.max_concurrency,
      priority: form.priority,
      nudge_url: form.nudge_url || null,
      can_wake: form.can_wake === "yes",
      wake_timeout_seconds: form.wake_timeout_seconds,
    };
  }

  router.get("/workers", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!can(context.grants, "view_workers", GLOBAL)) {
      return notFound(res, "AI workers", "There is no such page.");
    }
    // Where no timer runs (serverless), a silent worker is found out when someone looks
    await markStaleWorkersDown(deps.db, now() - WORKER_STALE_MS);
    const workers = await listAiWorkers(deps.db);
    const canManage = can(context.grants, "manage_workers", GLOBAL);
    res.send(
      page(
        { title: "AI workers", session: sessionOf(context), current: "workers" },
        html`<p>
            Programs that run next to a model server and pull AI requests from the queue. A worker
            that stops sending heartbeats is marked down, and another may take over its requests. A
            worker with a nudge address is idle while it has nothing to do, and unreachable when it
            does not answer a nudge.
          </p>
          <table class="admin-table">
            <thead>
              <tr>
                <th>Worker</th>
                <th>Status</th>
                <th>Priority</th>
                <th>Models</th>
                <th>At once</th>
                <th>Loaded now</th>
                <th>Last heartbeat</th>
              </tr>
            </thead>
            <tbody>
              ${workers.map(
                (worker) =>
                  html`<tr>
                    <td>
                      ${canManage ? html`<a href="/workers/${worker.id}">${worker.name}</a>` : worker.name}
                    </td>
                    <td>${statusTag(worker, now())}</td>
                    <td>${worker.priority}</td>
                    <td>${worker.models.join(", ")}</td>
                    <td>${worker.max_concurrency}</td>
                    <td>${worker.loaded_models.join(", ") || "—"}</td>
                    <td>
                      ${worker.last_heartbeat_at === null ? "never" : formatTime(worker.last_heartbeat_at)}
                    </td>
                  </tr>`,
              )}
            </tbody>
          </table>
          ${
            canManage
              ? html`<section class="admin-section">
                  <h2>New AI worker</h2>
                  <form class="admin-form admin-form--stacked" method="post" action="/workers">
                    ${csrfField(context)} ${workerFields("new-worker")}
                    <div><button type="submit">Make</button></div>
                  </form>
                </section>`
              : ""
          }`,
      ),
    );
  });

  router.post("/workers", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    if (!can(context.grants, "manage_workers", GLOBAL)) {
      return refused(res, "New AI worker", "You cannot change AI workers.");
    }
    const fields = readWorkerForm(req, res);
    if (fields === undefined) return;
    const at = now();
    const made = await deps.db.transaction(async (tx) => {
      const created = await createAiWorker(tx, fields, at);
      if (created === undefined) return undefined;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "ai_worker_created",
          target_kind: "ai_worker",
          target_id: created.worker.id,
          detail: {
            name: fields.name,
            models: [...fields.models],
            priority: fields.priority ?? 1,
            nudge_url: fields.nudge_url ?? null,
            can_wake: fields.can_wake ?? false,
          },
        },
        at,
      );
      return created;
    });
    if (made === undefined) {
      res
        .status(409)
        .send(errorPage("New AI worker", "There is already an AI worker with that name."));
      return;
    }
    res.send(
      secretPage(context, made.worker, made.secret, `Made the AI worker ${made.worker.name}.`),
    );
  });

  router.get("/workers/:id", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!can(context.grants, "manage_workers", GLOBAL)) {
      return notFound(res, "AI worker", "There is no such AI worker.");
    }
    const worker = await loadWorker(req, res);
    if (worker === undefined) return;
    const disabled = worker.disabled_at !== null;
    res.send(
      page(
        { title: worker.name, session: sessionOf(context), current: "workers" },
        html`<p>
            AI worker <span class="admin-code">${worker.id}</span>, made
            ${formatTime(worker.created_at)} UTC, secret made
            ${formatTime(worker.secret_rotated_at)} UTC. ${statusTag(worker, now())}
            ${disabled ? html`Disabled ${formatTime(worker.disabled_at ?? 0)} UTC.` : ""}
            ${
              worker.unreachable_since === null
                ? ""
                : html`Nudges unanswered since ${formatTime(worker.unreachable_since)} UTC.`
            }
          </p>
          <form class="admin-form admin-form--stacked" method="post" action="/workers/${worker.id}">
            ${csrfField(context)} ${workerFields("edit-worker", worker)}
            <div><button type="submit">✔︎ Save</button></div>
          </form>
          <section class="admin-section">
            <h2>${disabled ? "Enable" : "Disable"}</h2>
            <p>
              ${
                disabled
                  ? "Its secret works again, and it can pull requests once it sends a heartbeat."
                  : "Its secret stops working and it is marked down, so other workers may take over what it was running."
              }
            </p>
            <form
              class="admin-inline-form"
              method="post"
              action="/workers/${worker.id}/${disabled ? "enable" : "disable"}"
            >
              ${csrfField(context)}
              <button type="submit">${disabled ? "Enable" : "Disable"}</button>
            </form>
          </section>
          <section class="admin-section">
            <h2>New secret</h2>
            <p>The current secret stops working at once. The new one is shown once.</p>
            <form class="admin-inline-form" method="post" action="/workers/${worker.id}/rotate">
              ${csrfField(context)}
              <button type="submit">Make a new secret</button>
            </form>
          </section>`,
      ),
    );
  });

  router.post("/workers/:id", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    if (!can(context.grants, "manage_workers", GLOBAL)) {
      return refused(res, "AI worker", "You cannot change AI workers.");
    }
    const worker = await loadWorker(req, res);
    if (worker === undefined) return;
    const fields = readWorkerForm(req, res);
    if (fields === undefined) return;
    const changed = await deps.db.transaction(async (tx) => {
      if (!(await updateAiWorker(tx, worker.id, fields))) return false;
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "ai_worker_changed",
          target_kind: "ai_worker",
          target_id: worker.id,
          detail: {
            name: fields.name,
            models: [...fields.models],
            max_concurrency: fields.max_concurrency,
            priority: fields.priority ?? 1,
            nudge_url: fields.nudge_url ?? null,
            can_wake: fields.can_wake ?? false,
          },
        },
        now(),
      );
      return true;
    });
    if (!changed) {
      res.status(409).send(errorPage("AI worker", "There is already an AI worker with that name."));
      return;
    }
    res.redirect(303, `/workers/${worker.id}`);
  });

  for (const [path, disable] of [
    ["disable", true],
    ["enable", false],
  ] as const) {
    router.post(`/workers/:id/${path}`, async (req: AdminRequest, res: AdminResponse) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      if (!can(context.grants, "manage_workers", GLOBAL)) {
        return refused(res, "AI worker", "You cannot change AI workers.");
      }
      const worker = await loadWorker(req, res);
      if (worker === undefined) return;
      const at = now();
      await deps.db.transaction(async (tx) => {
        await setAiWorkerDisabled(tx, worker.id, disable ? at : null);
        await recordAudit(
          tx,
          {
            actor: context.user.id,
            action: disable ? "ai_worker_disabled" : "ai_worker_enabled",
            target_kind: "ai_worker",
            target_id: worker.id,
          },
          at,
        );
      });
      res.redirect(303, `/workers/${worker.id}`);
    });
  }

  router.post("/workers/:id/rotate", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    if (!can(context.grants, "manage_workers", GLOBAL)) {
      return refused(res, "AI worker", "You cannot change AI workers.");
    }
    const worker = await loadWorker(req, res);
    if (worker === undefined) return;
    const at = now();
    const secret = await deps.db.transaction(async (tx) => {
      const made = await rotateAiWorkerSecret(tx, worker.id, at);
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "ai_worker_secret_rotated",
          target_kind: "ai_worker",
          target_id: worker.id,
        },
        at,
      );
      return made;
    });
    if (secret === undefined) return notFound(res, "AI worker", "There is no such AI worker.");
    res.send(secretPage(context, worker, secret, `Made a new secret for ${worker.name}.`));
  });

  return router;
}
