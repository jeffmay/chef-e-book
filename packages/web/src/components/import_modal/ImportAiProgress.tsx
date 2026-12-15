import {
  type AiJobKind,
  COMMON_EQUIPMENT,
  INTERPRET_BLOCK_LIMIT,
  type InterpretedBlock,
  type InterpretedRecipe,
  type InterpretJob,
  ORGANIZE_BATCH_SIZE,
  type OrganizeItem,
  type ParentSuggestion,
  type SkippedItems,
} from "@recipe-book/shared";
import { useEffect, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { ServerAi, ServerAiFailure } from "../../server/serverAiClient.ts";
import { Modal } from "../modal/Modal.tsx";
import { keepOpen } from "./keepOpen.ts";
import "./ImportAiProgress.css";

/** What there is to ask the server; `null` for a job that was not ticked. */
export type AiWork = {
  organize: ReadonlyDeep<OrganizeItem>[] | null;
  interpret: InterpretJob[] | null;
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
  /** The server to ask. */
  ai: ServerAi;
  /** Whether that server runs requests as jobs (one per kind of work). */
  jobs: boolean;
  /** The book being imported into, which the server's jobs are for. */
  book: { id: string; name?: string | undefined };
  onDone: (answers: AiAnswers) => void;
  /** Go back to the options without finishing. */
  onBack: () => void;
  /** Carry on to the preview without any suggestions. */
  onSkip: () => void;
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}>;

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
  onBack,
  onSkip,
  onClose,
}: ImportAiProgressProps) {
  const [organized, setOrganized] = useState(0);
  const [interpreted, setInterpreted] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** Whether the error ends the run, so Retry would only be refused again. */
  const [final, setFinal] = useState(false);
  const [paused, setPaused] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** The jobs started and not yet finished, by kind. */
  const jobsRef = useRef<Partial<Record<AiJobKind, string>>>({});
  const failedRef = useRef(false);
  // Answers so far, kept across retries
  const answeredRef = useRef<{
    organized: number;
    interpreted: number;
    parents: ParentSuggestion[];
    instructions: InterpretedRecipe[];
    skipped: SkippedItems;
  }>({
    organized: 0,
    interpreted: 0,
    parents: [],
    instructions: [],
    skipped: { ingredients: [], blocks: [] },
  });

  // The effect must not restart just because the parent made a new callback
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  // Jobs still open when the dialog moves on are finished: failed when the person leaves on an
  // error they did not retry (even one Retry might have got past: the run ended on it, and the
  // step's error reason on the server says which), done otherwise, including a run left midway
  useEffect(() => {
    const open = jobsRef;
    const failed = failedRef;
    return () => {
      for (const jobId of Object.values(open.current)) void ai.finishJob(jobId, failed.current);
      open.current = {};
    };
  }, [ai]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const answered = answeredRef.current;
    const open = jobsRef.current;

    /** Shows why a request failed; `true` so callers can `return fail(...)`. */
    function fail(result: { reason: ServerAiFailure; message: string }, kind?: AiJobKind) {
      if (result.reason === "paused") {
        setPaused(true);
        return true;
      }
      failedRef.current = true;
      if (FINAL.has(result.reason)) {
        setFinal(true);
        // An ended job takes no more steps; nothing is left to finish
        if (kind !== undefined && result.reason === "stopped") delete open[kind];
      }
      setError(result.message);
      return true;
    }

    /**
     * The job for `kind`, started if need be: its id, `undefined` on a server without jobs, or
     * `null` when it could not be started (after saying why) or the dialog moved on.
     */
    async function jobFor(kind: AiJobKind): Promise<string | undefined | null> {
      if (!jobs) return undefined;
      const existing = open[kind];
      if (existing !== undefined) return existing;
      const started = await ai.startJob(
        { kind, book_id: book.id, ...(book.name !== undefined && { book_name: book.name }) },
        signal,
      );
      if (signal.aborted) {
        // Started all the same: let the server know nobody will use it
        if (started.ok) void ai.finishJob(started.value.job_id, false);
        return null;
      }
      if (!started.ok) {
        fail(started);
        return null;
      }
      open[kind] = started.value.job_id;
      return started.value.job_id;
    }

    function finish(kind: AiJobKind) {
      const jobId = open[kind];
      if (jobId === undefined) return;
      delete open[kind];
      void ai.finishJob(jobId, false);
    }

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
        );
        if (signal.aborted) return;
        if (!result.ok) {
          fail(result, "organize_ingredients");
          return;
        }
        answered.parents.push(...result.value.suggestions);
        answered.skipped.ingredients.push(...(result.value.skipped ?? []));
        setSkippedCount(answered.skipped.ingredients.length + answered.skipped.blocks.length);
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
        const skippedBlocks: SkippedItems["blocks"] = [];
        for (let start = 0; start < recipe.blocks.length; start += INTERPRET_BLOCK_LIMIT) {
          const result = await ai.interpretInstructions(
            {
              ingredients: recipe.ingredients,
              equipment: [...COMMON_EQUIPMENT],
              blocks: recipe.blocks.slice(start, start + INTERPRET_BLOCK_LIMIT),
              ...(jobId !== undefined && { job_id: jobId }),
            },
            signal,
          );
          if (signal.aborted) return;
          if (!result.ok) {
            fail(result, "interpret_instructions");
            return;
          }
          blocks.push(...result.value.blocks);
          for (const blockId of result.value.skipped ?? []) {
            skippedBlocks.push({ recipe_id: recipe.recipe_id, block_id: blockId });
          }
        }
        answered.instructions.push({ recipe_id: recipe.recipe_id, blocks });
        answered.skipped.blocks.push(...skippedBlocks);
        answered.interpreted++;
        setInterpreted(answered.interpreted);
        setSkippedCount(answered.skipped.ingredients.length + answered.skipped.blocks.length);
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
    setError(null);
    setPaused(false);
    failedRef.current = false;
    setAttempt((n) => n + 1);
  }

  // A paused job is asked again after a while, until it is resumed or the person moves on
  useEffect(() => {
    if (!paused) return;
    const timer = setTimeout(() => {
      setPaused(false);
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
              Interpreting instructions: {interpreted} of {work.interpret.length} recipes
            </p>
          )}
          {skippedCount > 0 && <p>Skipped so far: {skippedCount}</p>}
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
