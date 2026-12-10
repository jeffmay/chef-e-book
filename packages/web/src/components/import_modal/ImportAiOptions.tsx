import type { AiStatusResponse } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import "./ImportAiOptions.css";

export type ImportAiOptionsProps = ReadonlyDeep<{
  /** `null` while the server is being asked. */
  status: AiStatusResponse | null;
  useAi: boolean;
  organize: boolean;
  onUseAiChange: (useAi: boolean) => void;
  onOrganizeChange: (organize: boolean) => void;
}>;

/** Whether to have the server's model tidy up what is imported, and which jobs to give it. */
export function ImportAiOptions({
  status,
  useAi,
  organize,
  onUseAiChange,
  onOrganizeChange,
}: ImportAiOptionsProps) {
  const available = status?.available === true;
  return (
    <fieldset className="import-ai-options">
      <legend>Server AI</legend>
      <label className="import-ai-options-choice">
        <input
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
        </div>
      )}
    </fieldset>
  );
}
