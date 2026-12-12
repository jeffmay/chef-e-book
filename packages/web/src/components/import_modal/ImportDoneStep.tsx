import { type ImportPlan, type SkippedRow, summarizeImportPlan } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { Modal } from "../modal/Modal.tsx";
import { ImportSkippedList } from "./ImportSkippedList.tsx";
import { keepOpen } from "./keepOpen.ts";

export type ImportDoneStepProps = ReadonlyDeep<{
  title: string;
  applied: ImportPlan | null;
  skipped: SkippedRow[];
  /** Closes the import, from a button: see `keepOpen`. */
  onClose: () => void;
}>;

/** What the import did. */
export function ImportDoneStep({ title, applied, skipped, onClose }: ImportDoneStepProps) {
  const result = applied === null ? null : summarizeImportPlan(applied, "done");
  return (
    <Modal
      title={title}
      onClose={keepOpen}
      onEnterClickId="close"
      buttons={{ close: { text: "Close", dangerous: false, onClick: onClose } }}
    >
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
    </Modal>
  );
}
