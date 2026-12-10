import { ORGANIZE_BATCH_SIZE, type OrganizeItem, type ParentSuggestion } from "@recipe-book/shared";
import { useEffect, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { organizeIngredients } from "../../server/serverAiClient.ts";
import { Modal } from "../modal/Modal.tsx";
import "./ImportAiProgress.css";

export type ImportAiProgressProps = ReadonlyDeep<{
  title: string;
  /** What to ask about. A new array starts the work again. */
  items: OrganizeItem[];
  onDone: (suggestions: ParentSuggestion[]) => void;
  /** Go back to the options without finishing. */
  onBack: () => void;
  /** Carry on to the preview without any suggestions. */
  onSkip: () => void;
  onClose: () => boolean;
}>;

/** Asks the server about the ingredients, a batch at a time, saying how far it has got. */
export function ImportAiProgress({
  title,
  items,
  onDone,
  onBack,
  onSkip,
  onClose,
}: ImportAiProgressProps) {
  const [done, setDone] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // The effect must not restart just because the parent made a new callback
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const suggestions: ParentSuggestion[] = [];
      for (let start = 0; start < items.length; start += ORGANIZE_BATCH_SIZE) {
        const batch = items.slice(start, start + ORGANIZE_BATCH_SIZE);
        const result = await organizeIngredients({ items: batch }, controller.signal);
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setError(result.message);
          return;
        }
        suggestions.push(...result.value.suggestions);
        setDone(start + batch.length);
      }
      onDoneRef.current(suggestions);
    })();
    return () => controller.abort();
  }, [items, attempt]);

  function retry() {
    setError(null);
    setDone(0);
    setAttempt((n) => n + 1);
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      buttons={{
        back: { text: "Back", dangerous: false, onClick: onBack },
        skip: {
          text: error === null ? "Skip AI" : "Continue without AI",
          dangerous: false,
          onClick: onSkip,
        },
        retry: { text: "Retry", dangerous: false, onClick: retry, disabled: error === null },
      }}
    >
      <div className="import-ai-progress">
        <p role="status">
          Organizing ingredients: {done} of {items.length}
        </p>
        {error !== null && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
