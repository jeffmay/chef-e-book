import type { ServerUrl } from "@recipe-book/shared";
import { useEffect, useId, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { AiServerChoice } from "../../hooks/useServerAiStatus.ts";
import "./ImportAiOptions.css";

export type ImportAiOptionsProps = ReadonlyDeep<{
  /** Each linked server, and whether it can run AI for the user. */
  choices: AiServerChoice[];
  /** The server the AI would run on: one of the ready `choices`, or `null` when none is. */
  server: ServerUrl | null;
  onServerChange: (server: ServerUrl) => void;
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
 * Whether to have a server's model tidy up what is imported, which of the user's linked servers to
 * ask (when more than one can), and which jobs to give it.
 */
export function ImportAiOptions({
  choices,
  server,
  onServerChange,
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
  const available = server !== null;
  const ready = choices.filter((choice) => choice.state === "ready");
  const checking = choices.some((choice) => choice.state === "checking");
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
        <input
          ref={useAiRef}
          type="checkbox"
          id={`${uid}-use-ai`}
          checked={useAi && available}
          disabled={!available}
          onChange={(e) => onUseAiChange(e.target.checked)}
        />
        Use server AI
      </label>
      {choices.length === 0 && <small>Link a server on your profile to use its AI.</small>}
      {ready.length === 0 && checking && <small role="status">Checking your servers…</small>}
      {ready.length === 0 &&
        choices.map((choice) =>
          choice.state === "unusable" ? (
            <small key={choice.server} className="import-ai-options-problem">
              {choice.server}: {choice.reason}
            </small>
          ) : null,
        )}
      {ready.length === 1 && ready[0] !== undefined && (
        <small>
          On {ready[0].server}
          {ready[0].license === null ? "" : `, licensed: ${ready[0].license}`}
        </small>
      )}
      {ready.length > 1 && (
        <div className="import-ai-options-server">
          <label htmlFor={`${uid}-server`}>Server</label>
          <select
            id={`${uid}-server`}
            value={server ?? ""}
            onChange={(e) => {
              const picked = ready.find((choice) => choice.server === e.target.value);
              if (picked !== undefined) onServerChange(picked.server);
            }}
          >
            {ready.map((choice) => (
              <option key={choice.server} value={choice.server}>
                {choice.license === null ? choice.server : `${choice.server} (${choice.license})`}
              </option>
            ))}
          </select>
        </div>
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
