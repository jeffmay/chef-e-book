import type { ImportScope } from "./ImportModal.tsx";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import { keepOpen } from "./keepOpen.ts";

export type ImportScopeStepProps = ReadonlyDeep<{
  title: string;
  scope: ImportScope;
  sourceLabel: string;
  items: { id: string; label: string }[];
  picked: Set<string>;
  onPickedChange: (picked: Set<string>) => void;
  onBack: () => void;
  onNext: () => void;
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}>;

/** What to bring from a book on this device. */
export function ImportScopeStep({
  title,
  scope,
  sourceLabel,
  items,
  picked,
  onPickedChange,
  onBack,
  onNext,
  onClose,
}: ImportScopeStepProps) {
  function togglePicked(id: string) {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onPickedChange(next);
  }

  return (
    <Modal
      title={title}
      onClose={keepOpen}
      onEnterClickId="next"
      buttons={{
        back: { text: "Back", dangerous: false, onClick: onBack },
        next: {
          text: "Next",
          dangerous: false,
          disabled: picked.size === 0,
          onClick: onNext,
        },
        cancel: { text: "Cancel", dangerous: false, onClick: onClose },
      }}
    >
      <div className="import-modal-body">
        <p>
          Choose what to bring from <strong>{sourceLabel}</strong>
          {scope === "recipes" ? ". The ingredients each recipe needs come with it." : "."}
        </p>
        <div className="import-modal-list-actions">
          <button type="button" onClick={() => onPickedChange(new Set(items.map((i) => i.id)))}>
            Select all
          </button>
          <button type="button" onClick={() => onPickedChange(new Set())}>
            Select none
          </button>
          <span role="status">{picked.size} selected</span>
        </div>
        {items.length === 0 ? (
          <p>This book has no {scope === "recipes" ? "recipes" : "ingredients"}.</p>
        ) : (
          <ul
            className="import-modal-list"
            aria-label={scope === "recipes" ? "Recipes" : "Ingredients"}
          >
            {items.map((item) => (
              <li key={item.id} className="import-modal-choice">
                <label className="import-modal-choice">
                  <input
                    type="checkbox"
                    id={`import-pick-${item.id}`}
                    checked={picked.has(item.id)}
                    aria-label={`Import ${item.label}`}
                    onChange={() => togglePicked(item.id)}
                  />
                  {item.label}
                </label>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
