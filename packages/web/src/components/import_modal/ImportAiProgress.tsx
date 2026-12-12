import {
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
import { interpretInstructions, organizeIngredients } from "../../server/serverAiClient.ts";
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

export type ImportAiProgressProps = ReadonlyDeep<{
  title: string;
  work: AiWork;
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
 * it has got. Retrying carries on from what failed.
 */
export function ImportAiProgress({
  title,
  work,
  onDone,
  onBack,
  onSkip,
  onClose,
}: ImportAiProgressProps) {
  const [organized, setOrganized] = useState(0);
  const [interpreted, setInterpreted] = useState(0);
  const [skippedCount, setSkippedCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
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

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const answered = answeredRef.current;
    void (async () => {
      const items = work.organize ?? [];
      while (answered.organized < items.length) {
        const start = answered.organized;
        const batch = items.slice(start, start + ORGANIZE_BATCH_SIZE);
        const result = await organizeIngredients({ items: batch }, signal);
        if (signal.aborted) return;
        if (!result.ok) {
          setError(result.message);
          return;
        }
        answered.parents.push(...result.value.suggestions);
        answered.skipped.ingredients.push(...(result.value.skipped ?? []));
        setSkippedCount(answered.skipped.ingredients.length + answered.skipped.blocks.length);
        answered.organized = start + batch.length;
        setOrganized(answered.organized);
      }

      const jobs = work.interpret ?? [];
      for (let job = jobs[answered.interpreted]; job; job = jobs[answered.interpreted]) {
        const blocks: InterpretedBlock[] = [];
        const skippedBlocks: SkippedItems["blocks"] = [];
        for (let start = 0; start < job.blocks.length; start += INTERPRET_BLOCK_LIMIT) {
          const result = await interpretInstructions(
            {
              ingredients: job.ingredients,
              equipment: [...COMMON_EQUIPMENT],
              blocks: job.blocks.slice(start, start + INTERPRET_BLOCK_LIMIT),
            },
            signal,
          );
          if (signal.aborted) return;
          if (!result.ok) {
            setError(result.message);
            return;
          }
          blocks.push(...result.value.blocks);
          for (const blockId of result.value.skipped ?? []) {
            skippedBlocks.push({ recipe_id: job.recipe_id, block_id: blockId });
          }
        }
        answered.instructions.push({ recipe_id: job.recipe_id, blocks });
        answered.skipped.blocks.push(...skippedBlocks);
        answered.interpreted++;
        setInterpreted(answered.interpreted);
        setSkippedCount(answered.skipped.ingredients.length + answered.skipped.blocks.length);
      }

      onDoneRef.current({
        parents: work.organize === null ? null : answered.parents,
        instructions: work.interpret === null ? null : answered.instructions,
        skipped: answered.skipped,
      });
    })();
    return () => controller.abort();
  }, [work, attempt]);

  function retry() {
    setError(null);
    setAttempt((n) => n + 1);
  }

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
        retry: { text: "Retry", dangerous: false, onClick: retry, disabled: error === null },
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
