import { useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import "./SaveSessionDialog.css";

export type SaveSessionDialogProps = ReadonlyDeep<{
  title: string;
  /** Label of the one required field. */
  fieldLabel: string;
  initialValue: string;
  /** Why the value cannot be saved, or `null` when it can. */
  validate: (value: string) => string | null;
  onSave: (value: string) => void;
  onCancel: () => void;
}>;

/** Asks for the name a save from a session needs: a version summary or a recipe name. */
export function SaveSessionDialog({
  title,
  fieldLabel,
  initialValue,
  validate,
  onSave,
  onCancel,
}: SaveSessionDialogProps) {
  const [value, setValue] = useState(initialValue);
  const error = validate(value);

  return (
    <Modal
      title={title}
      buttons={{
        cancel: { text: "↩ Cancel", dangerous: false, onClick: onCancel },
        save: {
          text: "✔︎ Save",
          dangerous: false,
          onClick: () => onSave(value.trim()),
          disabled: error !== null,
        },
      }}
      onEnterClickId="save"
      onClose={() => {
        onCancel();
        return true;
      }}
    >
      <label className="save-session-dialog-label" htmlFor="save-session-dialog-value">
        {fieldLabel}
        <span className="field-required" aria-hidden="true">
          *
        </span>
        <input
          id="save-session-dialog-value"
          className={error !== null ? "field-input--error" : ""}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label={fieldLabel}
          required
        />
        {error !== null && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
      </label>
    </Modal>
  );
}
