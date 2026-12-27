import {
  type AiJobKind,
  type StartAiJobResponse,
  COMMON_CONTAINERS,
  COMMON_EQUIPMENT,
  type InferredContainer,
  INTERPRET_BLOCK_LIMIT,
  type AiRequestStateListener,
  type InterpretedBlock,
  type InterpretedRecipe,
  type InterpretJob,
  ORGANIZE_BATCH_SIZE,
  type OrganizeItem,
  type ParentSuggestion,
  type ServerUrl,
  type SkippedItems,
} from "@recipe-book/shared";
import { useEffect, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { ServerAi, ServerAiFailure, ServerResult } from "../../server/serverAiClient.ts";
import { Modal } from "../modal/Modal.tsx";
import { keepOpen } from "./keepOpen.ts";
import "./ImportAiProgress.css";

/** What there is to ask the server; `null` for a job that was not ticked. */
export type AiWork = {
  organize: ReadonlyDeep<OrganizeItem>[] | null;
  /** The recipes whose text is read, for their steps, their containers, or both at once. */
  interpret: InterpretJob[] | null;
  /** Whether reading that text turns it into steps. */
  steps: boolean;
  /** Whether reading that text groups the ingredients into containers. */
  containers: boolean;
};

export type AiAnswers = {
  parents: ParentSuggestion[] | null;
  instructions: InterpretedRecipe[] | null;
  /** What the server could not get an answer about. */
  skipped: SkippedItems;
};

/** How long to wait before asking a paused job again. */
export const PAUSED_RETRY_MS = 15_000;

/** Failures that end the run: asking again would only be refused again. */
const FINAL: ReadonlySet<ServerAiFailure> = new Set(["stopped", "unlicensed", "over_limit"]);

export type ImportAiProgressProps = ReadonlyDeep<{
  title: string;
  work: AiWork;
  /** The server to ask. Changing it carries on with the other one. */
  ai: ServerAi;
  /** Whether that server runs requests as jobs (one per kind of work). */
  jobs: boolean;
  /** The book being imported into, which the server's jobs are for. */
  book: { id: string; name?: string | undefined };
  onDone: (answers: AiAnswers) => void;
  /** The server could not be used (a pause is not a failure). */
  onFailure: (message: string) => void;
  /** Go back to the options without finishing. */
  onBack: () => void;
  /** Carry on to the preview without any suggestions. */
  onSkip: () => void;
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}>;

const countSkipped = ({ ingredients, blocks, containers }: ReadonlyDeep<SkippedItems>) =>
  ingredients.length + blocks.length + (containers?.length ?? 0);

/** What is being done with the recipes' text. */
function readingText({ steps, containers }: ReadonlyDeep<AiWork>): string {
  if (!containers) return "Interpreting instructions";
  return steps ? "Interpreting instructions and inferring containers" : "Inferring containers";
}

/**
 * Asks the server about the ingredients a batch at a time, then about each recipe, saying how far
 * it has got. On a server that runs jobs, each kind of work is one job, started before its first
 * request and finished after its last (or when the dialog moves on). Retrying carries on from what
 * failed, in the same job. A job an admin paused is asked again every `PAUSED_RETRY_MS`; one that
 * was stopped, or a license that is missing or used up, ends the run.
 */
export function ImportAiProgress({
  title,
  work,
  ai,
  jobs,
  book,
  onDone,
  onFailure,
  onBack,
  onSkip,
  onClose,
}: ImportAiProgressProps) {
  const [organized, setOrganized] = useState(0);
  const [interpreted, setInterpreted] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  /** Why the run stopped, and on which server: another one starts afresh. */
  const [failure, setFailure] = useState<{
    server: ServerUrl;
    message: string;
    /** Whether it ends the run, so Retry would only be refused again. */
    final: boolean;
  } | null>(null);
  const error = failure?.server === ai.server ? failure.message : null;
  const final = failure?.server === ai.server && failure.final;
  /** Whether the server has queued the step for a worker that has not picked it up yet. */
  const [queued, setQueued] = useState<{ server: ServerUrl; waking?: string | undefined } | null>(
    null,
  );
  const waiting = queued?.server === ai.server;
  const [pausedOn, setPausedOn] = useState<ServerUrl | null>(null);
  const paused = pausedOn === ai.server;
  const [attempt, setAttempt] = useState(0);
  /** The jobs started and not yet finished, by kind. */
  const jobsRef = useRef<Partial<Record<AiJobKind, string>>>({});
  /**
   * Jobs being started, by server and kind, shared by every run of the effect: StrictMode runs it
   * twice, and both must use one job.
   */
  const startingRef = useRef(new Map<string, Promise<ServerResult<StartAiJobResponse>>>());
  /** The server `jobsRef` holds jobs of. */
  const serverRef = useRef(ai.server);
  const failedRef = useRef(false);
  const mountedRef = useRef(true);
  // Answers so far, kept across retries
  const answeredRef = useRef<{
    organized: number;
    interpreted: number;
    parents: ParentSuggestion[];
    instructions: InterpretedRecipe[];
    skipped: Required<SkippedItems>;
  }>({
    organized: 0,
    interpreted: 0,
    parents: [],
    instructions: [],
    skipped: { ingredients: [], blocks: [], containers: [] },
  });

  // The effect must not restart just because the parent made a new callback
  const onDoneRef = useRef(onDone);
  const onFailureRef = useRef(onFailure);
  useEffect(() => {
    onDoneRef.current = onDone;
    onFailureRef.current = onFailure;
  });

  // Jobs still open when the dialog moves on are finished: failed when the person leaves on an
  // error they did not retry (even one Retry might have got past: the run ended on it, and the
  // step's error reason on the server says which), done otherwise, including a run left midway
  useEffect(() => {
    const open = jobsRef;
    const failed = failedRef;
    const mounted = mountedRef;
    mounted.current = true;
    serverRef.current = ai.server;
    failed.current = false;
    return () => {
      mounted.current = false;
      for (const jobId of Object.values(open.current)) void ai.finishJob(jobId, failed.current);
      open.current = {};
    };
  }, [ai]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const answered = answeredRef.current;

    /** Shows why a request failed; `true` so callers can `return fail(...)`. */
    function fail(result: { reason: ServerAiFailure; message: string }, kind?: AiJobKind) {
      if (result.reason === "paused") {
        setPausedOn(ai.server);
        return true;
      }
      failedRef.current = true;
      // An ended job takes no more steps; nothing is left to finish
      if (kind !== undefined && result.reason === "stopped") delete jobsRef.current[kind];
      setFailure({ server: ai.server, message: result.message, final: FINAL.has(result.reason) });
      onFailureRef.current(result.message);
      return true;
    }

    /**
     * The job for `kind`, started if need be: its id, `undefined` on a server without jobs, or
     * `null` when it could not be started (after saying why) or the dialog moved on.
     */
    async function jobFor(kind: AiJobKind): Promise<string | undefined | null> {
      if (!jobs) return undefined;
      const existing = jobsRef.current[kind];
      if (existing !== undefined) return existing;
      const key = `${ai.server} ${kind}`;
      let starting = startingRef.current.get(key);
      if (starting === undefined) {
        // Not aborted with the run: a job the server starts is always learned of, so it is finished
        starting = ai.startJob({
          kind,
          book_id: book.id,
          ...(book.name !== undefined && { book_name: book.name }),
        });
        startingRef.current.set(key, starting);
      }
      const started = await starting;
      if (!started.ok) {
        startingRef.current.delete(key);
        if (!signal.aborted) fail(started);
        return null;
      }
      if (!mountedRef.current || serverRef.current !== ai.server) {
        // The dialog moved on (or to another server) while it started: nobody will use it
        startingRef.current.delete(key);
        void ai.finishJob(started.value.job_id, false);
        return null;
      }
      // Kept even when this run was abandoned (StrictMode's), so the next run or leaving uses it
      jobsRef.current[kind] = started.value.job_id;
      return signal.aborted ? null : started.value.job_id;
    }

    function finish(kind: AiJobKind) {
      const jobId = jobsRef.current[kind];
      if (jobId === undefined) return;
      delete jobsRef.current[kind];
      startingRef.current.delete(`${ai.server} ${kind}`);
      void ai.finishJob(jobId, false);
    }

    /** Hears from the server whether a queued step is still waiting for a worker, or waking one. */
    const noteState: AiRequestStateListener = (state, waking) =>
      setQueued(state === "queued" ? { server: ai.server, waking } : null);

    void (async () => {
      const items = work.organize ?? [];
      while (answered.organized < items.length) {
        const jobId = await jobFor("organize_ingredients");
        if (jobId === null) return;
        const start = answered.organized;
        const batch = items.slice(start, start + ORGANIZE_BATCH_SIZE);
        const result = await ai.organizeIngredients(
          { items: batch, ...(jobId !== undefined && { job_id: jobId }) },
          signal,
          noteState,
        );
        setQueued(null);
        if (signal.aborted) return;
        if (!result.ok) {
          fail(result, "organize_ingredients");
          return;
        }
        answered.parents.push(...result.value.suggestions);
        answered.skipped.ingredients.push(...(result.value.skipped ?? []));
        setSkippedCount(countSkipped(answered.skipped));
        answered.organized = start + batch.length;
        setOrganized(answered.organized);
      }

      finish("organize_ingredients");

      const recipes = work.interpret ?? [];
      for (
        let recipe = recipes[answered.interpreted];
        recipe;
        recipe = recipes[answered.interpreted]
      ) {
        const jobId = await jobFor("interpret_instructions");
        if (jobId === null) return;
        const blocks: InterpretedBlock[] = [];
        const containers: InferredContainer[] = [];
        const skippedBlocks: SkippedItems["blocks"] = [];
        let containersSkipped = false;
        for (let start = 0; start < recipe.blocks.length; start += INTERPRET_BLOCK_LIMIT) {
          const result = await ai.interpretInstructions(
            {
              ingredients: recipe.ingredients,
              equipment: [...COMMON_EQUIPMENT],
              blocks: recipe.blocks.slice(start, start + INTERPRET_BLOCK_LIMIT),
              ...(work.containers && { containers: [...COMMON_CONTAINERS] }),
              ...(work.containers && !work.steps && { containers_only: true }),
              ...(jobId !== undefined && { job_id: jobId }),
            },
            signal,
            noteState,
          );
          setQueued(null);
          if (signal.aborted) return;
          if (!result.ok) {
            fail(result, "interpret_instructions");
            return;
          }
          if (work.containers) {
            containers.push(...(result.value.containers ?? []));
            // A server too old to know of containers sends none, and does not say it skipped them
            containersSkipped ||=
              result.value.containers_skipped === true || result.value.containers === undefined;
          }
          // Such a server sends steps whether or not they were asked for
          if (!work.steps) continue;
          blocks.push(...result.value.blocks);
          for (const blockId of result.value.skipped ?? []) {
            skippedBlocks.push({ recipe_id: recipe.recipe_id, block_id: blockId });
          }
        }
        answered.instructions.push({
          recipe_id: recipe.recipe_id,
          blocks,
          ...(work.containers && { containers }),
        });
        if (containersSkipped) answered.skipped.containers.push(recipe.recipe_id);
        answered.skipped.blocks.push(...skippedBlocks);
        answered.interpreted++;
        setInterpreted(answered.interpreted);
        setSkippedCount(countSkipped(answered.skipped));
      }

      finish("interpret_instructions");
      onDoneRef.current({
        parents: work.organize === null ? null : answered.parents,
        instructions: work.interpret === null ? null : answered.instructions,
        skipped: answered.skipped,
      });
    })();
    return () => controller.abort();
  }, [work, attempt, ai, jobs, book.id, book.name]);

  function retry() {
    setFailure(null);
    setPausedOn(null);
    failedRef.current = false;
    setAttempt((n) => n + 1);
  }

  // A paused job is asked again after a while, until it is resumed or the person moves on
  useEffect(() => {
    if (!paused) return;
    const timer = setTimeout(() => {
      setPausedOn(null);
      setAttempt((n) => n + 1);
    }, PAUSED_RETRY_MS);
    return () => clearTimeout(timer);
  }, [paused, attempt]);

  return (
    <Modal
      title={title}
      onClose={keepOpen}
      buttons={{
        back: { text: "Back", dangerous: false, onClick: onBack },
        skip: {
          text: error === null ? "Skip AI" : "Continue without AI",
          dangerous: false,
          onClick: onSkip,
        },
        retry: {
          text: "Retry",
          dangerous: false,
          onClick: retry,
          disabled: (error === null && !paused) || final,
        },
        cancel: { text: "Cancel", dangerous: false, onClick: onClose },
      }}
    >
      <div className="import-ai-progress">
        <div role="status">
          {work.organize !== null && work.organize.length > 0 && (
            <p>
              Organizing ingredients: {organized} of {work.organize.length}
            </p>
          )}
          {work.interpret !== null && (
            <p>
              {readingText(work)}: {interpreted} of {work.interpret.length} recipes
            </p>
          )}
          {skippedCount > 0 && <p>Skipped so far: {skippedCount}</p>}
          {waiting && !paused && (
            <p>
              {queued?.waking === undefined
                ? `Waiting for an AI worker on ${ai.server}…`
                : `Waking the AI worker ${queued.waking} on ${ai.server}…`}
            </p>
          )}
          {paused && (
            <p>
              Paused on {ai.server} by its admin. Asking again every {PAUSED_RETRY_MS / 1000}{" "}
              seconds.
            </p>
          )}
        </div>
        {error !== null && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
