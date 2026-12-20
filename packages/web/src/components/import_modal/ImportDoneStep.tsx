import { type ImportPlan, type SkippedRow, summarizeImportPlan } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import { ImportSkippedList } from "./ImportSkippedList.tsx";
import { keepOpen } from "./keepOpen.ts";

export type ImportDoneStepProps = ReadonlyDeep<{
  title: string;
  applied: ImportPlan | null;
  skipped: SkippedRow[];
  /** Opens the recipe that was imported. Absent when there is none to open. */
  onOpen?: (() => void) | undefined;
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}>;

/** What the import did. */
export function ImportDoneStep({ title, applied, skipped, onOpen, onClose }: ImportDoneStepProps) {
  const result = applied === null ? null : summarizeImportPlan(applied, "done");
  const close = { text: "Close", dangerous: false, onClick: onClose };
  const body = (
    <div className="import-modal-body">
      {result !== null && (
        <>
          <p className="import-modal-summary" role="status">
            {result.message}
          </p>
          {result.warnings.map((warning) => (
            <p key={warning} className="field-error">
              {warning}
            </p>
          ))}
        </>
      )}
      <ImportSkippedList rows={skipped} done />
      <p>"Undo" in the header takes the whole import back.</p>
    </div>
  );
  if (onOpen === undefined) {
    return (
      <Modal title={title} onClose={keepOpen} onEnterClickId="close" buttons={{ close }}>
        {body}
      </Modal>
    );
  }
  return (
    <Modal
      title={title}
      onClose={keepOpen}
      onEnterClickId="open"
      buttons={{ open: { text: "Open the recipe", dangerous: false, onClick: onOpen }, close }}
    >
      {body}
    </Modal>
  );
}
