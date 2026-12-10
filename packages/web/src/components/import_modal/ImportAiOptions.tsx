import type { AiStatusResponse } from "@recipe-book/shared";
import { useEffect, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import "./ImportAiOptions.css";

export type ImportAiOptionsProps = ReadonlyDeep<{
  /** `null` while the server is being asked. */
  status: AiStatusResponse | null;
  useAi: boolean;
  organize: boolean;
  interpret: boolean;
  /** Whether what is being imported has recipes, whose text could be interpreted. */
  canInterpret: boolean;
  onUseAiChange: (useAi: boolean) => void;
  onOrganizeChange: (organize: boolean) => void;
  /** Asks the server again. Absent when there is none to ask. */
  onRecheck?: (() => void) | undefined;
  onInterpretChange: (interpret: boolean) => void;
}>;

/** Whether to have the server's model tidy up what is imported, and which jobs to give it. */
export function ImportAiOptions({
  status,
  useAi,
  organize,
  interpret,
  canInterpret,
  onUseAiChange,
  onOrganizeChange,
  onRecheck,
  onInterpretChange,
}: ImportAiOptionsProps) {
  const available = status?.available === true;
  const useAiRef = useRef<HTMLInputElement>(null);
  const [askedAgain, setAskedAgain] = useState(false);
  // "Check again" goes away once the server answers; focus must not fall out of the dialog with it
  useEffect(() => {
    if (askedAgain && available) useAiRef.current?.focus();
  }, [askedAgain, available]);
  return (
    <fieldset className="import-ai-options">
      <legend>Server AI</legend>
      <label className="import-ai-options-choice">
        <input
          ref={useAiRef}
          type="checkbox"
          id="import-use-server-ai"
          checked={useAi && available}
          disabled={!available}
          onChange={(e) => onUseAiChange(e.target.checked)}
        />
        Use server AI
      </label>
      {status === null && <small role="status">Checking the server…</small>}
      {status !== null && !status.available && <small>{status.reason}</small>}
      {/* Stays while it is asking, so the button that was pressed keeps the focus */}
      {onRecheck !== undefined && !available && (status !== null || askedAgain) && (
        <button
          type="button"
          className="import-ai-options-recheck"
          onClick={() => {
            setAskedAgain(true);
            onRecheck();
          }}
        >
          Check again
        </button>
      )}
      {useAi && available && (
        <div className="import-ai-options-tasks">
          <label className="import-ai-options-choice">
            <input
              type="checkbox"
              id="import-ai-organize"
              checked={organize}
              onChange={(e) => onOrganizeChange(e.target.checked)}
            />
            Organize ingredients
          </label>
          <small>Suggests parent ingredients. You review them before anything is imported.</small>
          {canInterpret && (
            <>
              <label className="import-ai-options-choice">
                <input
                  type="checkbox"
                  id="import-ai-interpret"
                  checked={interpret}
                  onChange={(e) => onInterpretChange(e.target.checked)}
                />
                Interpret instructions
              </label>
              <small>Turns each recipe's written method into steps. You review them too.</small>
            </>
          )}
        </div>
      )}
    </fieldset>
  );
}
