import { AiJobKind, AiJobState, Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { type AdminRequest, type AdminResponse, adminRouter, type AdminRouter } from "../http.ts";
import { recordAudit } from "../../audit/auditLog.ts";
import type { LoadedAiModel } from "../../jobs/aiJobControl.ts";
import {
  type AiJob,
  type AiJobStep,
  aiJobSteps,
  deleteAiJobResults,
  getAiJob,
  listAiJobs,
  applyAiJobEvent,
  type AiJobEvent,
  nextAiJobState,
} from "../../jobs/aiJobs.ts";
import { type AdminAction, can, type PermissionTarget } from "../../permissions/permissions.ts";
import { listGroups } from "../../serverUsers/groups.ts";
import { AiJobId, GroupId, ServerUserId } from "../../types/ids.ts";
import {
  type AdminAppDependencies,
  type AdminContext,
  adminOf,
  allowChange,
  csrfField,
  readForm,
} from "../adminRequest.ts";
import { html, type SafeHtml } from "../html.ts";
import { page } from "../layout.ts";
import { confirmBox, formatTime, notFound, queryText, refused, sessionOf } from "./common.ts";

const ConfirmForm = Companion("ConfirmForm", type({ confirm: "'yes'" }));

const KIND_LABELS = {
  organize_ingredients: "Organize ingredients",
  interpret_instructions: "Interpret instructions",
} as const satisfies Record<AiJobKind, string>;

/** The permission target for a job: its group, and the server user who started it. */
function jobTarget(context: AdminContext, job: AiJob): PermissionTarget {
  return {
    kind: "job",
    ...(job.server_user_id !== null && {
      server_user: { id: job.server_user_id, group_ids: [...context.groupsOf(job.server_user_id)] },
    }),
    ...(job.group_id !== null && { group_id: job.group_id }),
  };
}

function canOnJob(context: AdminContext, action: AdminAction, job: AiJob): boolean {
  return can(context.grants, action, jobTarget(context, job));
}

/** Milliseconds as seconds, such as `1.5 s`. */
function seconds(ms: number | null): string {
  return ms === null ? "" : `${(ms / 1000).toFixed(1)} s`;
}

/** Bytes as gigabytes, such as `4.2 GB`. */
function gigabytes(bytes: number): string {
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}

function stateTag(state: AiJobState): SafeHtml {
  return state === "running"
    ? html`<span class="admin-tag admin-tag--solid">running</span>`
    : html`<span class="admin-tag">${state}</span>`;
}

function loadedModelsPanel(models: readonly LoadedAiModel[] | undefined): SafeHtml {
  if (models === undefined) return html``;
  return html`<section class="admin-section">
    <h2>Loaded in the AI engine</h2>
    ${
      models.length === 0
        ? html`<p>No model is loaded, or the engine cannot be reached.</p>`
        : html`<table class="admin-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Size</th>
                <th>In GPU memory</th>
                <th>Unloads at</th>
              </tr>
            </thead>
            <tbody>
              ${models.map(
                (model) =>
                  html`<tr>
                    <td class="admin-code">${model.name}</td>
                    <td>${gigabytes(model.size_bytes)}</td>
                    <td>${gigabytes(model.vram_bytes)}</td>
                    <td>${model.expires_at ?? ""}</td>
                  </tr>`,
              )}
            </tbody>
          </table>`
    }
  </section>`;
}

function filterForm(
  state: AiJobState | undefined,
  kind: AiJobKind | undefined,
  groups: readonly { id: string; name: string }[],
  groupId: string | undefined,
  serverUserId: string | undefined,
): SafeHtml {
  const option = (value: string, label: string, selected: boolean) =>
    html`<option value="${value}" ${selected ? html`selected` : ""}>${label}</option>`;
  return html`<form class="admin-form" method="get" action="/jobs">
    ${serverUserId === undefined ? "" : html`<input type="hidden" name="server_user" value="${serverUserId}" />`}
    <div class="admin-form__field">
      <label for="jobs-filter-state">State</label>
      <select id="jobs-filter-state" name="state">
        ${option("", "Any", state === undefined)}
        ${AiJobState.values.map((value) => option(value, value, value === state))}
      </select>
    </div>
    <div class="admin-form__field">
      <label for="jobs-filter-kind">Kind</label>
      <select id="jobs-filter-kind" name="kind">
        ${option("", "Any", kind === undefined)}
        ${AiJobKind.values.map((value) => option(value, KIND_LABELS[value], value === kind))}
      </select>
    </div>
    <div class="admin-form__field">
      <label for="jobs-filter-group">Group</label>
      <select id="jobs-filter-group" name="group">
        ${option("", "Any", groupId === undefined)}
        ${groups.map((group) => option(group.id, group.name, group.id === groupId))}
      </select>
    </div>
    <div><button type="submit">Filter</button></div>
  </form>`;
}

/** A query parameter checked by `check`, or `undefined` when absent or wrong. */
function queryOf<T>(req: AdminRequest, name: string, check: (value: string) => T | type.errors) {
  const text = queryText(req, name);
  if (text === undefined) return undefined;
  const value = check(text);
  return value instanceof type.errors ? undefined : value;
}

function stepRow(step: AiJobStep, index: number, showText: boolean): SafeHtml {
  const text = (label: string, value: string | null) =>
    value === null
      ? ""
      : html`<details>
          <summary>${label}</summary>
          <pre class="admin-pre">${value}</pre>
        </details>`;
  return html`<tr>
    <td>${index + 1}</td>
    <td>${formatTime(step.started_at)}</td>
    <td class="admin-code">${step.model}</td>
    <td>
      ${seconds(step.total_ms)}${step.load_ms === null ? "" : html` (load ${seconds(step.load_ms)})`}
    </td>
    <td>${count(step.prompt_tokens)} / ${count(step.answer_tokens)}</td>
    <td>
      ${step.finished_at === null ? html`<span class="admin-tag admin-tag--solid">running</span>` : ""}
      ${step.error_reason === null ? "" : html`<span class="admin-tag">${step.error_reason}</span>`}
      ${
        showText
          ? html`${text("System prompt", step.system)} ${text("Prompt", step.prompt)}
            ${text("Answer", step.answer)}`
          : ""
      }
    </td>
  </tr>`;
}

/**
 * `/jobs` (server AI jobs, with what the engine has loaded) and `/jobs/:id` (a job's steps and
 * their prompts, with pause, resume, stop and delete results).
 */
export function createJobPagesRouter(deps: AdminAppDependencies): AdminRouter {
  const router = adminRouter();
  const now = deps.now ?? Date.now;

  router.get("/jobs", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    const state = queryOf(req, "state", (text) => AiJobState.type(text));
    const kind = queryOf(req, "kind", (text) => AiJobKind.type(text));
    const groupId = queryOf(req, "group", (text) => GroupId.type(text));
    const serverUserId = queryOf(req, "server_user", (text) => ServerUserId.type(text));
    const [jobs, groups, models] = await Promise.all([
      listAiJobs(deps.db, { state, kind, group_id: groupId, server_user_id: serverUserId }),
      listGroups(deps.db),
      deps.jobControl?.loadedModels(),
    ]);
    const visible = jobs.filter((job) => canOnJob(context, "view_identity", job));
    const visibleGroups = groups.filter((group) =>
      can(context.grants, "view_identity", { kind: "group", id: group.id }),
    );
    res.send(
      page(
        { title: "AI jobs", session: sessionOf(context), current: "jobs" },
        html`<p>
            Each job is one run of a Server AI feature for one book. Its steps are the prompts sent
            to the model.
            ${deps.jobControl === undefined ? "" : html`New jobs use <span class="admin-code">${deps.jobControl.model}</span>.`}
          </p>
          ${loadedModelsPanel(models)}
          ${filterForm(state, kind, visibleGroups, groupId, serverUserId)}
          ${
            visible.length === 0
              ? html`<p>No jobs.</p>`
              : html`<table class="admin-table">
                  <thead>
                    <tr>
                      <th>Started (UTC)</th>
                      <th>Kind</th>
                      <th>Book user</th>
                      <th>Group</th>
                      <th>State</th>
                      <th>Steps</th>
                      <th>Tokens</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${visible.map(
                      (job) =>
                        html`<tr>
                          <td><a href="/jobs/${job.id}">${formatTime(job.created_at)}</a></td>
                          <td>${KIND_LABELS[job.kind]}</td>
                          <td>${job.book_username ?? job.book_user_id}</td>
                          <td>${job.group_name ?? ""}</td>
                          <td>${stateTag(job.state)}</td>
                          <td>${job.step_count}</td>
                          <td>${count(job.prompt_tokens + job.answer_tokens)}</td>
                        </tr>`,
                    )}
                  </tbody>
                </table>`
          }`,
      ),
    );
  });

  /** The job named in the path, when the admin may see it; otherwise answers 404. */
  async function loadJob(req: AdminRequest, res: AdminResponse, context: AdminContext) {
    const id = AiJobId.type(req.params["id"]);
    const job = id instanceof type.errors ? undefined : await getAiJob(deps.db, id);
    if (job === undefined || !canOnJob(context, "view_identity", job)) {
      notFound(res, "AI job", "There is no such AI job.");
      return undefined;
    }
    return job;
  }

  router.get("/jobs/:id", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    const job = await loadJob(req, res, context);
    if (job === undefined) return;
    const steps = await aiJobSteps(deps.db, job.id);
    const showText = canOnJob(context, "view_details", job);
    const control = canOnJob(context, "control_job", job);
    const action = (event: AiJobEvent, label: string, danger = false) =>
      nextAiJobState(job.state, event) === undefined
        ? ""
        : html`<form class="admin-inline-form" method="post" action="/jobs/${job.id}/${event}">
            ${csrfField(context)}
            <button type="submit" ${danger ? html`class="admin-button--danger"` : ""}>
              ${label}
            </button>
          </form>`;
    res.send(
      page(
        { title: `${KIND_LABELS[job.kind]} job`, session: sessionOf(context), current: "jobs" },
        html`<table class="admin-table admin-table--facts">
            <tbody>
              <tr>
                <th>Job</th>
                <td class="admin-code">${job.id}</td>
              </tr>
              <tr>
                <th>State</th>
                <td>${stateTag(job.state)}</td>
              </tr>
              <tr>
                <th>Book user</th>
                <td>
                  <a href="/book-users/${job.book_user_id}"
                    >${job.book_username ?? job.book_user_id}</a
                  >
                </td>
              </tr>
              <tr>
                <th>Server user</th>
                <td>
                  ${job.server_user_id === null ? "" : html`<a href="/server-users/${job.server_user_id}">${job.server_username ?? job.server_user_id}</a>`}
                </td>
              </tr>
              <tr>
                <th>Paid by</th>
                <td>
                  ${job.group_id === null ? "no license" : html`<a href="/groups/${job.group_id}">${job.group_name ?? job.group_id}</a>`}
                </td>
              </tr>
              <tr>
                <th>Book</th>
                <td>${job.book_name ?? ""} <span class="admin-code">${job.book_id}</span></td>
              </tr>
              <tr>
                <th>Model</th>
                <td class="admin-code">${job.model}</td>
              </tr>
              <tr>
                <th>Started, last change (UTC)</th>
                <td>${formatTime(job.created_at)}, ${formatTime(job.updated_at)}</td>
              </tr>
              <tr>
                <th>Tokens (prompt / answer)</th>
                <td>${count(job.prompt_tokens)} / ${count(job.answer_tokens)}</td>
              </tr>
            </tbody>
          </table>
          ${
            control && nextAiJobState(job.state, "stop") !== undefined
              ? html`<section class="admin-section">
                  <h2>Control</h2>
                  <p>
                    Pausing lets the step in flight finish and holds the rest until resumed.
                    Stopping ends the step in flight and the job.
                  </p>
                  ${action("pause", "Pause")} ${action("resume", "Resume")}
                  ${action("stop", "✕ Stop", true)}
                </section>`
              : ""
          }
          <section class="admin-section">
            <h2>Steps</h2>
            ${
              job.results_deleted_at === null
                ? ""
                : html`<p>
                    Prompts and answers were deleted ${formatTime(job.results_deleted_at)} UTC; what
                    the steps used is kept.
                  </p>`
            }
            ${
              steps.length === 0
                ? html`<p>No steps yet.</p>`
                : html`<table class="admin-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Started (UTC)</th>
                        <th>Model</th>
                        <th>Took</th>
                        <th>Tokens (prompt / answer)</th>
                        <th>${showText ? "Outcome and text" : "Outcome"}</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${steps.map((step, index) => stepRow(step, index, showText))}
                    </tbody>
                  </table>`
            }
          </section>
          ${
            canOnJob(context, "delete_job_results", job) && job.results_deleted_at === null
              ? html`<section class="admin-section">
                  <h2>Delete results</h2>
                  <p>
                    Deletes every prompt and answer of this job. What it used stays, for the
                    license's counts.
                  </p>
                  <form class="admin-form" method="post" action="/jobs/${job.id}/delete-results">
                    ${csrfField(context)}
                    ${confirmBox("delete-results-confirm", "Delete this job's prompts and answers")}
                    <div><button type="submit" class="admin-button--danger">✕ Delete</button></div>
                  </form>
                </section>`
              : ""
          }`,
      ),
    );
  });

  for (const [event, auditAction] of [
    ["pause", "ai_job_paused"],
    ["resume", "ai_job_resumed"],
    ["stop", "ai_job_stopped"],
  ] as const) {
    router.post(`/jobs/:id/${event}`, async (req: AdminRequest, res: AdminResponse) => {
      const context = adminOf(req);
      if (!allowChange(req, res, deps, context)) return;
      const job = await loadJob(req, res, context);
      if (job === undefined) return;
      if (!canOnJob(context, "control_job", job)) {
        return refused(res, "AI job", "You cannot control this AI job.");
      }
      const at = now();
      await deps.db.transaction(async (tx) => {
        if (!(await applyAiJobEvent(tx, job.id, event, at))) return;
        await recordAudit(
          tx,
          { actor: context.user.id, action: auditAction, target_kind: "ai_job", target_id: job.id },
          at,
        );
      });
      if (event === "stop") deps.jobControl?.stop(job.id);
      res.redirect(303, `/jobs/${job.id}`);
    });
  }

  router.post("/jobs/:id/delete-results", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    const job = await loadJob(req, res, context);
    if (job === undefined) return;
    if (!canOnJob(context, "delete_job_results", job)) {
      return refused(res, "AI job", "You cannot delete this AI job's results.");
    }
    if (readForm(req, res, ConfirmForm) === undefined) return;
    const at = now();
    await deps.db.transaction(async (tx) => {
      await deleteAiJobResults(tx, job.id, at);
      await recordAudit(
        tx,
        {
          actor: context.user.id,
          action: "ai_job_results_deleted",
          target_kind: "ai_job",
          target_id: job.id,
        },
        at,
      );
    });
    res.redirect(303, `/jobs/${job.id}`);
  });

  return router;
}
