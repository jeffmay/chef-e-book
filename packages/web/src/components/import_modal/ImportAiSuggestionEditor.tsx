import { ingredientNameKey, type OrganizeRow, type SuggestionEdit } from "@recipe-book/shared";
import { useId, useMemo, useRef, useState } from "react";
import CreatableSelect from "react-select/creatable";
import type { ReadonlyDeep } from "type-fest";
import { AcceptOrCancelEditor } from "../accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import { EditActions } from "../edit_actions/EditActions.tsx";
import "./ImportAiSuggestionEditor.css";

type TargetOption = { label: string; value: string };

export type ImportAiSuggestionEditorProps = ReadonlyDeep<{
  row: OrganizeRow;
  /** The ingredients the book or the file already has. */
  existingNames: string[];
  /** Ingredients other suggestions would create. */
  proposedNames: string[];
  /** `includeShared`: also move the other rows that name the same new ingredient. */
  onAccept: (edit: SuggestionEdit, includeShared: boolean) => void;
  onCancel: () => void;
}>;

const optionFor = (name: string): TargetOption => ({ label: name, value: name });

/** Changes what one suggestion does, and which ingredient it does it with. */
export function ImportAiSuggestionEditor({
  row,
  existingNames,
  proposedNames,
  onAccept,
  onCancel,
}: ImportAiSuggestionEditorProps) {
  const uid = useId();
  const [action, setAction] = useState(row.action);
  const [name, setName] = useState(row.target_name);
  // Typed into the field but not yet picked from its list. A ref, because a touch device's field
  // blurs while it is still picking, before any re-render
  const typed = useRef("");
  const [includeShared, setIncludeShared] = useState(true);

  const childKey = ingredientNameKey(row.child_name);
  const options = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const option of [...existingNames, ...proposedNames]) {
      const key = ingredientNameKey(option);
      if (key !== childKey && !byKey.has(key)) byKey.set(key, option);
    }
    return [...byKey.values()].sort((a, b) => a.localeCompare(b)).map(optionFor);
  }, [existingNames, proposedNames, childKey]);

  const key = ingredientNameKey(name);
  const problem =
    key === ""
      ? "Choose an ingredient."
      : key === childKey
        ? "Choose a different ingredient."
        : undefined;
  const isNew = !existingNames.some((existing) => ingredientNameKey(existing) === key);

  function accept() {
    if (problem !== undefined) return;
    onAccept({ action, target_name: name }, row.shared_with.length > 0 && includeShared);
  }

  return (
    <AcceptOrCancelEditor
      cancelLabel={`Cancel changes to suggestion for ${row.child_name}`}
      acceptLabel={`Accept changes to suggestion for ${row.child_name}`}
      onCancel={onCancel}
      onAccept={accept}
      autoFocus
    >
      <div className="import-ai-suggestion-editor">
        <strong>{row.child_name}</strong>
        <div className="import-ai-suggestion-editor-fields">
          <select
            id={`${uid}-action`}
            aria-label={`What to do with ${row.child_name}`}
            value={action}
            onChange={(e) => setAction(e.target.value === "merge" ? "merge" : "parent")}
          >
            <option value="parent">Put under</option>
            <option value="merge" disabled={row.merge_blocked !== undefined}>
              Merge into
            </option>
          </select>
          <CreatableSelect<TargetOption>
            className="import-ai-suggestion-editor-target"
            classNamePrefix="import-ai-suggestion-editor"
            inputId={`${uid}-target`}
            aria-label={`Ingredient for ${row.child_name}`}
            options={options}
            value={name === "" ? null : optionFor(name)}
            onChange={(option) => {
              typed.current = "";
              setName(option?.value ?? "");
            }}
            onInputChange={(value, meta) => {
              if (meta.action === "input-change") typed.current = value;
            }}
            // A name typed and then left, as by pressing "✔︎", is still the choice
            onBlur={() => {
              if (typed.current.trim() !== "") setName(typed.current.trim());
              typed.current = "";
            }}
            filterOption={(option, input) =>
              option.label.toLowerCase().includes(input.trim().toLowerCase()) ||
              ingredientNameKey(option.label) === ingredientNameKey(input)
            }
            isValidNewOption={(input) => {
              const wanted = ingredientNameKey(input);
              return (
                wanted !== "" &&
                wanted !== childKey &&
                !options.some((o) => ingredientNameKey(o.value) === wanted)
              );
            }}
            formatCreateLabel={(input) => `New ingredient "${input.trim()}"`}
            menuPortalTarget={document.body}
            menuPosition="fixed"
            menuPlacement="auto"
          />
          <EditActions />
        </div>
        {problem !== undefined ? (
          <p className="field-error" role="alert">
            {problem}
          </p>
        ) : (
          isNew && <small>"{name}" will be created.</small>
        )}
        {row.merge_blocked !== undefined && <small>{row.merge_blocked}</small>}
        {row.shared_with.length > 0 && (
          <label className="import-ai-suggestion-editor-shared">
            <input
              type="checkbox"
              id={`${uid}-shared`}
              checked={includeShared}
              onChange={(e) => setIncludeShared(e.target.checked)}
            />
            Also change the other {row.shared_with.length} under {row.target_name}
          </label>
        )}
      </div>
    </AcceptOrCancelEditor>
  );
}
