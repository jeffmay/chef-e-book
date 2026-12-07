import { useId, useMemo, useRef, useEffect, type MouseEvent } from "react";
import CreatableSelect from "react-select/creatable";
import { components as SelectComponents, type SelectInstance } from "react-select";
import type { GroupBase, MenuProps, MultiValue } from "react-select";
import type { ReadonlyDeep } from "type-fest";
import { AcceptOrCancelEditor } from "../accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import "./LabelEditor.css";

type LabelOption = ReadonlyDeep<{
  label: string;
  value: string;
}>;

// Intercepts non-left-click mousedown to prevent focus steal that would close the dropdown.
function LabelEditorMenu(props: MenuProps<LabelOption, true, GroupBase<LabelOption>>) {
  return (
    <SelectComponents.Menu
      {...props}
      innerProps={{
        ...props.innerProps,
        onMouseDown: (e: MouseEvent<HTMLDivElement>) => {
          if (e.button !== 0) {
            e.preventDefault();
            return;
          }
          props.innerProps.onMouseDown?.(e);
        },
      }}
    />
  );
}

type LabelEditorBaseProps = ReadonlyDeep<{
  selectedLabelNames: string[];
  allLabelNames: string[];
  ariaLabel: string;
  placeholder?: string;
  onChange: (names: readonly string[]) => void;
  commitAriaLabel?: string;
  commitDisabled?: boolean;
  autoFocus?: boolean;
  /**
   * Whether a name typed in that is not already an option may be created. Omit to allow any
   * non-blank name; a field whose labels follow a convention (`key:value`) uses it to refuse a
   * name that does not.
   */
  isValidNewName?: (name: string) => boolean;
}>;

/**
 * Accept and cancel come as a pair: the editor answers Enter and Escape only
 * when it can do both, so a lone handler would be silently ignored by the keys.
 * Pass neither and the editor is a plain field that leaves both keys to the
 * editor or modal around it.
 */
export type LabelEditorProps = LabelEditorBaseProps &
  (
    | { readonly onCommit: () => void; readonly onCancel: () => void }
    | { readonly onCommit?: undefined; readonly onCancel?: undefined }
  );

export function LabelEditor({
  selectedLabelNames,
  allLabelNames,
  ariaLabel,
  placeholder,
  onChange,
  onCommit,
  onCancel,
  commitAriaLabel,
  commitDisabled,
  autoFocus = false,
  isValidNewName,
}: LabelEditorProps) {
  const uid = useId();
  const selectRef = useRef<SelectInstance<LabelOption, true>>(null);

  useEffect(() => {
    if (autoFocus && selectRef.current) {
      selectRef.current.focus();
      selectRef.current.openMenu("first");
    }
  }, [autoFocus]);

  const selectedOptions = useMemo(
    () => selectedLabelNames.map((name) => ({ label: name, value: name })),
    [selectedLabelNames],
  );

  const allOptions = useMemo(
    () => allLabelNames.map((name) => ({ label: name, value: name })),
    [allLabelNames],
  );

  function handleChange(newValue: MultiValue<LabelOption>): void {
    onChange(newValue.map((opt) => opt.value));
  }

  const editor = (
    <span className="ingredients-table-label-editor">
      <CreatableSelect<LabelOption, true>
        isMulti
        value={selectedOptions}
        options={allOptions}
        onChange={handleChange}
        inputId={`${uid}-labels`}
        aria-label={ariaLabel}
        placeholder={placeholder}
        {...(isValidNewName !== undefined && {
          isValidNewOption: (input, _value, options) =>
            input.trim() !== "" &&
            isValidNewName(input) &&
            !options.some((o) => "label" in o && o.label === input.trim()),
        })}
        menuPortalTarget={document.body}
        menuPosition="fixed"
        menuPlacement="auto"
        classNamePrefix="label-editor"
        ref={selectRef}
        components={{ Menu: LabelEditorMenu }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.stopPropagation();
          }
        }}
      />
      <div className="ingredients-table-label-edit-buttons">
        {onCancel !== undefined && (
          <button
            type="button"
            className="ingredients-table-cancel-btn"
            onClick={onCancel}
            aria-label="Cancel edit"
          >
            ↩
          </button>
        )}
        {onCommit !== undefined && (
          <button
            type="button"
            className="ingredients-table-confirm-btn"
            onClick={onCommit}
            disabled={commitDisabled}
            aria-label={commitAriaLabel ?? "Confirm edit"}
          >
            ✔︎
          </button>
        )}
      </div>
    </span>
  );

  // Only an editor that can be both accepted and cancelled answers the keyboard.
  // Without both handlers there is nothing for Enter or Escape to do, and
  // swallowing them here would keep them from an editor further out.
  if (onCommit === undefined || onCancel === undefined) return editor;

  return (
    <AcceptOrCancelEditor
      cancelLabel="Cancel edit"
      acceptLabel={commitAriaLabel ?? "Confirm edit"}
      onCancel={onCancel}
      onAccept={() => {
        if (commitDisabled !== true) onCommit();
      }}
    >
      {editor}
    </AcceptOrCancelEditor>
  );
}
