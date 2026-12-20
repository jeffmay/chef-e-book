import { useEffect, useId, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { AiServerChoice } from "../../hooks/useServerAiStatus.ts";
import "./ImportAiOptions.css";

export type ImportAiOptionsProps = ReadonlyDeep<{
  /** Whether the user links any server. */
  linked: boolean;
  /** The server AI requests go to, and whether it can run AI; `null` when there is none. */
  choice: AiServerChoice | null;
  /** AI was asked for and cannot be used, with why. */
  onFailure: (failure: { server: AiServerChoice["server"]; reason: string }) => void;
  useAi: boolean;
  organize: boolean;
  interpret: boolean;
  containers: boolean;
  /** Whether what is being imported has recipes, whose text could be read. */
  canInterpret: boolean;
  onUseAiChange: (useAi: boolean) => void;
  onOrganizeChange: (organize: boolean) => void;
  /** Asks the server again. Absent when there is none to ask. */
  onRecheck?: (() => void) | undefined;
  onInterpretChange: (interpret: boolean) => void;
  onContainersChange: (containers: boolean) => void;
}>;

/**
 * Whether to have the chosen server's model tidy up what is imported, and which jobs to give it.
 * The server is chosen in the header's Servers menu, which opens when AI is asked of one that
 * cannot run it.
 */
export function ImportAiOptions({
  linked,
  choice,
  onFailure,
  useAi,
  organize,
  interpret,
  containers,
  canInterpret,
  onUseAiChange,
  onOrganizeChange,
  onRecheck,
  onInterpretChange,
  onContainersChange,
}: ImportAiOptionsProps) {
  const available = choice?.state === "ready";
  const checking = choice?.state === "checking";
  const uid = useId();
  const useAiRef = useRef<HTMLInputElement>(null);
  const [askedAgain, setAskedAgain] = useState(false);
  // "Check again" goes away once a server answers; focus must not fall out of the dialog with it
  useEffect(() => {
    if (askedAgain && available) useAiRef.current?.focus();
  }, [askedAgain, available]);
  return (
    <fieldset className="import-ai-options">
      <legend>Server AI</legend>
      <label className="import-ai-options-choice">
        {/* A server that cannot run AI leaves this pressable, so that pressing it shows why */}
        <input
          ref={useAiRef}
          type="checkbox"
          id={`${uid}-use-ai`}
          checked={useAi && available}
          disabled={choice === null || checking}
          onChange={(e) => {
            if (choice?.state === "unusable") {
              onFailure({ server: choice.server, reason: choice.reason });
              return;
            }
            onUseAiChange(e.target.checked);
          }}
        />
        Use server AI
      </label>
      {!linked && <small>Link a server from the Servers menu to use its AI.</small>}
      {linked && choice === null && (
        <small>No server is chosen for AI. Choose one in the Servers menu.</small>
      )}
      {choice?.state === "checking" && (
        <small role="status" className="import-ai-options-problem">
          Checking {choice.server}…
        </small>
      )}
      {choice?.state === "unusable" && (
        <small className="import-ai-options-problem">
          {choice.server}: {choice.reason}
        </small>
      )}
      {choice?.state === "ready" && (
        <small className="import-ai-options-problem">
          On {choice.server}
          {choice.license === null ? "" : `, licensed: ${choice.license}`}
        </small>
      )}
      {/* Stays while it is asking, so the button that was pressed keeps the focus */}
      {onRecheck !== undefined && !available && (!checking || askedAgain) && (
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
              id={`${uid}-organize`}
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
                  id={`${uid}-interpret`}
                  checked={interpret}
                  onChange={(e) => onInterpretChange(e.target.checked)}
                />
                Interpret instructions
              </label>
              <small>Turns each recipe's written method into steps. You review them too.</small>
              <label className="import-ai-options-choice">
                <input
                  type="checkbox"
                  id={`${uid}-containers`}
                  checked={containers}
                  onChange={(e) => onContainersChange(e.target.checked)}
                />
                Infer containers
              </label>
              <small>
                Groups each recipe's ingredients by what they are combined in, such as a bowl of dry
                ingredients. You review them too.
              </small>
            </>
          )}
        </div>
      )}
    </fieldset>
  );
}
