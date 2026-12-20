import {
  applyContainerSuggestions,
  applyInstructionSuggestions,
  applyParentSuggestions,
  buildIngredientExport,
  buildRecipeExport,
  collectInterpretableBlocks,
  collectOrganizeItems,
  type ExportSource,
  type FolderMode,
  type ImportOptions,
  type ImportPlan,
  IngredientId,
  loadId,
  type ParentSuggestion,
  planImportIntoDoc,
  type RecipeBookExport,
  RecipeFolderId,
  RecipeId,
  type RecipeMatchAction,
  servingPhraseMerges,
  type SkippedRow,
  type SuggestionEdit,
  tagSkippedItems,
  readExportSource,
  readImportFile,
  restrictBundleToIngredients,
  getBookMeta,
  getRecipeFoldersFlat,
  type ServerUrl,
} from "@recipe-book/shared";
import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import type { ReadonlyDeep } from "type-fest";
import { useBookDoc } from "../../contexts/docContext.ts";
import { useOptionalBookUndo } from "../../contexts/undoContext.ts";
import { useBookImport } from "../../hooks/useBookImport.ts";
import { useAiServers } from "../../hooks/useAiServers.ts";
import { besideServerName, useServerAiStatus } from "../../hooks/useServerAiStatus.ts";
import {
  type BookRegistryEntry,
  readBookRegistry,
  sortBooksByRecent,
} from "../../storage/bookRegistry.ts";
import { loadBookSource } from "../../storage/bookSource.ts";
import { type FoundWebRecipe, WebRecipeForm } from "../web_recipe_form/WebRecipeForm.tsx";
import { folderOptions } from "./folderOptions.ts";
import { ImportAiOptions } from "./ImportAiOptions.tsx";
import { type AiAnswers, ImportAiProgress, type AiWork } from "./ImportAiProgress.tsx";
import { ImportDoneStep } from "./ImportDoneStep.tsx";
import { ImportOptionsStep } from "./ImportOptionsStep.tsx";
import { ImportPreviewStep } from "./ImportPreviewStep.tsx";
import { ImportScopeStep } from "./ImportScopeStep.tsx";
import { type ImportSourceKind, ImportSourceStep } from "./ImportSourceStep.tsx";
import "./ImportModal.css";

export type ImportScope = "recipes" | "ingredients";

/** A recipe read from a web page, which is already here. */
export type ImportStart = ReadonlyDeep<{
  /** The site, for the dialog's title and the version's description. */
  label: string;
  bundle: RecipeBookExport;
  /** The destination folder to start with. */
  folderId?: RecipeFolderId;
}>;

export type ImportModalProps = ReadonlyDeep<{
  /** What the page it was opened from works with: recipes (and what they need), or ingredients. */
  scope: ImportScope;
  onClose: () => void;
  /**
   * Imports this instead of asking where from: the dialog starts at its options, and "Back" there
   * closes it.
   */
  start?: ImportStart;
  /** When given, the last step offers to open the recipe that was imported. */
  onOpenRecipe?: (recipeId: RecipeId) => void;
}>;

type Step = "source" | "scope" | "options" | "ai" | "preview" | "done";

type Chosen = {
  /** What the data is called in a version description: a file name, or a book name. */
  label: string;
  /** Set for a book on this device, whose contents the person narrows down; null for a file. */
  source: ExportSource | null;
  /** Set for a file, which is imported whole; null until a device book's scope is chosen. */
  bundle: ReadonlyDeep<RecipeBookExport> | null;
};

/**
 * Brings recipes (with the ingredients they need) or ingredients into the open book, from an export
 * file, from another book on this device, from a web page (recipes only), or from what `start`
 * gives, in steps: where from, what to bring (a device book only), where to put it and what to ask the server's AI to do, waiting for the
 * AI (when asked), a preview with a choice for each recipe the book already has and each AI
 * suggestion, and the result. The preview is a real plan made against the book as it is, and the
 * import itself is one undo step.
 */
export function ImportModal({ scope, onClose, start, onOpenRecipe }: ImportModalProps) {
  const { doc } = useBookDoc();
  const bookUndo = useOptionalBookUndo();
  const { importNow } = useBookImport();

  const [step, setStep] = useState<Step>(start === undefined ? "source" : "options");
  const [sourceKind, setSourceKind] = useState<ImportSourceKind>("file");
  const [webAddress, setWebAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [chosen, setChosen] = useState<Chosen | null>(
    start === undefined ? null : { label: start.label, source: null, bundle: start.bundle },
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [bundle, setBundle] = useState<ReadonlyDeep<RecipeBookExport> | null>(
    start?.bundle ?? null,
  );
  const [folderId, setFolderId] = useState<string>(start?.folderId ?? "");
  const [newFolderName, setNewFolderName] = useState("");
  const [folderMode, setFolderMode] = useState<FolderMode>("retain");
  const [onMatch, setOnMatch] = useState<RecipeMatchAction>("merge_version");
  const [overwriteKitchenware, setOverwriteKitchenware] = useState(false);
  const [recipeActions, setRecipeActions] = useState<Readonly<Record<string, RecipeMatchAction>>>(
    {},
  );
  const [applied, setApplied] = useState<ImportPlan | null>(null);
  /** What the AI skipped, among what was imported. */
  const [appliedSkipped, setAppliedSkipped] = useState<SkippedRow[]>([]);
  const aiServers = useAiServers();
  const { choice: aiChoice, recheck: recheckAi } = useServerAiStatus(aiServers);
  const readyAi = aiChoice?.state === "ready" ? aiChoice : null;
  /** The server the AI step runs on, and whether it runs jobs. */
  const [aiRun, setAiRun] = useState<{ server: ServerUrl; jobs: boolean } | null>(null);
  // Always asked for, never assumed. For a recipe from the web all the tasks apply, so they come
  // ticked under the box that turns the AI on.
  const [useAi, setUseAi] = useState(false);
  const [organize, setOrganize] = useState(start !== undefined);
  const [interpret, setInterpret] = useState(start !== undefined);
  const [inferContainers, setInferContainers] = useState(start !== undefined);
  const [aiWork, setAiWork] = useState<AiWork>({
    organize: null,
    interpret: null,
    steps: false,
    containers: false,
  });
  /** The merges found without the model, which join its suggestions when it is done. */
  const [phraseMerges, setPhraseMerges] = useState<ParentSuggestion[]>([]);
  /** `null` when the AI was not asked. */
  const [suggestions, setSuggestions] = useState<AiAnswers | null>(null);
  const [rejected, setRejected] = useState<ReadonlySet<string>>(new Set());
  /** What the person chose in place of a suggestion, by `suggestion_id`. */
  const [edits, setEdits] = useState<Record<string, SuggestionEdit>>({});
  /**
   * Whether to stop at the options for the AI's sake: whenever the user links a server, so that
   * one which cannot run AI for them can say why and be asked again.
   */
  const offerAi = aiServers.servers.length > 0;
  const { reportFailure } = aiServers;
  const reportAiFailure = useCallback(
    (server: ServerUrl, message: string) =>
      reportFailure(server, besideServerName(server, message)),
    [reportFailure],
  );
  // A run follows the server AI requests go to, once that one is ready
  if (step === "ai" && readyAi !== null && aiRun !== null && readyAi.server !== aiRun.server) {
    setAiRun({ server: readyAi.server, jobs: readyAi.status.jobs === true });
  }
  // Another server chosen during a run, which cannot run it, says why
  const otherUnusable =
    step === "ai" && aiChoice?.state === "unusable" && aiChoice.server !== aiRun?.server
      ? aiChoice
      : null;
  useEffect(() => {
    if (otherUnusable !== null) reportFailure(otherUnusable.server, otherUnusable.reason);
  }, [otherUnusable, reportFailure]);

  const books = useMemo<BookRegistryEntry[]>(() => {
    const activeId = getBookMeta(doc)?.id;
    return sortBooksByRecent(readBookRegistry().registry.books).filter((b) => b.id !== activeId);
  }, [doc]);
  const folders = useMemo(() => folderOptions(getRecipeFoldersFlat(doc)), [doc]);

  /** The options as chosen so far, stamped with the moment they are asked for. */
  const optionsAt = useCallback(
    (now: number): ImportOptions => ({
      folder_mode: folderMode,
      on_match: onMatch,
      overwrite_kitchenware: overwriteKitchenware,
      recipe_actions: recipeActions,
      source_label: chosen?.label ?? "an import",
      now,
      ...(folderId !== "" && { target_folder_id: loadId(RecipeFolderId, folderId) }),
      ...(newFolderName.trim() !== "" && { new_folder_name: newFolderName.trim() }),
    }),
    [folderMode, onMatch, overwriteKitchenware, recipeActions, chosen, folderId, newFolderName],
  );
  /** The bundle with the accepted AI suggestions applied to it, as the book is now. */
  const withSuggestions = useCallback(
    (original: ReadonlyDeep<RecipeBookExport>) => {
      if (suggestions === null) return { bundle: original, rows: null, skipped: [] };
      const instructions = applyInstructionSuggestions(
        original,
        aiWork.interpret ?? [],
        suggestions.instructions ?? [],
        { rejected },
      );
      const containers = applyContainerSuggestions(
        instructions.bundle,
        aiWork.interpret ?? [],
        suggestions.instructions ?? [],
        { rejected },
      );
      // After the steps and containers, so that a merge also repoints the ingredients they use
      const book = readExportSource(doc);
      const parents = applyParentSuggestions(containers.bundle, book, suggestions.parents ?? [], {
        rejected,
        edits,
        overwrite: overwriteKitchenware,
      });
      const tagged = tagSkippedItems(parents.bundle, original, book, suggestions.skipped, {
        overwrite: overwriteKitchenware,
      });
      return {
        bundle: tagged.bundle,
        rows: {
          parents: parents.rows,
          instructions: instructions.rows,
          containers: containers.rows,
        },
        skipped: tagged.rows,
      };
    },
    [suggestions, aiWork, rejected, edits, overwriteKitchenware, doc],
  );
  const preview = useMemo(() => {
    if (step !== "preview" || bundle === null) return null;
    const enhanced = withSuggestions(bundle);
    return {
      plan: planImportIntoDoc(doc, enhanced.bundle, optionsAt(Date.now())),
      suggestionRows: enhanced.rows,
      skippedRows: enhanced.skipped,
      /** What a suggestion can be pointed at. */
      existingNames: [...readExportSource(doc).ingredients, ...bundle.ingredients].map(
        (i) => i.name,
      ),
    };
  }, [step, bundle, doc, optionsAt, withSuggestions]);
  const plan: ImportPlan | null = preview?.plan ?? null;

  // ----- step: source -----------------------------------------------------------------------
  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target;
    const file = input.files?.[0];
    if (file === undefined) return;
    setError(null);
    try {
      const result = readImportFile(await file.text(), file.size);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      acceptBundle(result.bundle, { label: file.name, source: null, bundle: result.bundle });
    } catch (e) {
      setError(`Could not read "${file.name}": ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      // So choosing the same file again fires another change event.
      input.value = "";
    }
  }

  async function handleBook(book: ReadonlyDeep<BookRegistryEntry>) {
    setError(null);
    setLoading(true);
    try {
      const source = await loadBookSource(book.id);
      setChosen({ label: book.name, source, bundle: null });
      setPicked(new Set());
      setStep("scope");
    } catch (e) {
      setError(`Could not open "${book.name}": ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  function handleWebRecipe({ label, bundle: found }: FoundWebRecipe) {
    setError(null);
    setOrganize(true);
    setInterpret(true);
    setInferContainers(true);
    acceptBundle(found, { label, source: null, bundle: found });
  }

  /** A whole export (a file, or a recipe from the web) is ready: narrow it to the scope and go on. */
  function acceptBundle(whole: RecipeBookExport, next: Chosen) {
    if (scope === "ingredients") {
      const only = restrictBundleToIngredients(whole);
      if (only.ingredients.length === 0) {
        setError("This file has no ingredients to import.");
        return;
      }
      setBundle(only);
      setChosen(next);
      setSuggestions(null);
      setStep(offerAi ? "options" : "preview");
      return;
    }
    setBundle(whole);
    setChosen(next);
    setStep("options");
  }

  // ----- step: scope (device book) ----------------------------------------------------------
  const items = useMemo(() => {
    const source = chosen?.source;
    if (source === null || source === undefined) return [];
    if (scope === "ingredients") {
      return source.ingredients.map((i) => ({ id: String(i.id), label: i.name }));
    }
    const paths = new Map(folderOptions(source.recipe_folders).map((f) => [String(f.id), f.path]));
    return source.recipes
      .map((r) => {
        const path = r.parent_folder_id === undefined ? undefined : paths.get(r.parent_folder_id);
        return { id: String(r.id), label: path === undefined ? r.title : `${path} / ${r.title}` };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [chosen, scope]);

  function continueFromScope() {
    const source = chosen?.source;
    if (source === null || source === undefined) return;
    const info = { exported_at: Date.now() };
    const made =
      scope === "ingredients"
        ? buildIngredientExport(
            source,
            [...picked].map((id) => loadId(IngredientId, id)),
            info,
          )
        : buildRecipeExport(
            source,
            [...picked].map((id) => loadId(RecipeId, id)),
            info,
          );
    setBundle(made);
    setSuggestions(null);
    setStep(scope === "ingredients" && !offerAi ? "preview" : "options");
  }

  // ----- step: options -> ai -> preview -----------------------------------------------------
  function continueFromOptions() {
    if (bundle === null) return;
    setRejected(new Set());
    setEdits({});
    setSuggestions(null);
    const asking = useAi && readyAi !== null;
    setAiRun(
      readyAi === null ? null : { server: readyAi.server, jobs: readyAi.status.jobs === true },
    );
    const book = asking ? readExportSource(doc) : null;
    const organizing =
      book !== null && organize ? servingPhraseMerges(collectOrganizeItems(bundle, book)) : null;
    const work: AiWork = {
      organize: organizing && organizing.remaining,
      interpret:
        book !== null && (interpret || inferContainers) && scope === "recipes"
          ? collectInterpretableBlocks(bundle, book, { skipPresent: onMatch !== "keep_both" })
          : null,
      steps: interpret,
      containers: inferContainers,
    };
    setAiWork(work);
    setPhraseMerges(organizing?.suggestions ?? []);
    if ((work.organize?.length ?? 0) > 0 || (work.interpret?.length ?? 0) > 0) {
      setStep("ai");
      return;
    }
    // Asked for, but there is nothing to ask the model about
    if (organizing !== null || work.interpret !== null) {
      setSuggestions({
        parents: organizing && organizing.suggestions,
        instructions: work.interpret && [],
        skipped: { ingredients: [], blocks: [] },
      });
    }
    setStep("preview");
  }

  function toggleSuggestion(id: string) {
    setRejected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Takes a person's choice for a suggestion, which also accepts it. */
  function editSuggestion(id: string, edit: SuggestionEdit, includeShared: boolean) {
    const rows = preview?.suggestionRows?.parents ?? [];
    const shared = includeShared
      ? (rows.find((r) => r.suggestion_id === id)?.shared_with ?? [])
      : [];
    setEdits((prev) => {
      const next = { ...prev, [id]: edit };
      for (const other of shared) {
        // The others follow to the same ingredient, each still doing what it did
        const action = rows.find((r) => r.suggestion_id === other)?.action ?? edit.action;
        next[other] = { action, target_name: edit.target_name };
      }
      return next;
    });
    setRejected((prev) => new Set([...prev].filter((rejectedId) => rejectedId !== id)));
  }

  // ----- step: preview -> done --------------------------------------------------------------
  function runImport() {
    if (bundle === null) return;
    const enhanced = withSuggestions(bundle);
    const result = importNow(enhanced.bundle, optionsAt(Date.now()), bookUndo);
    // A recipe left out of the import has nothing to come back to
    const left = new Set(
      result.rows
        .filter((r) => r.entity === "recipe" && r.action === "skip")
        .map((r) => r.incoming_id),
    );
    setAppliedSkipped(
      enhanced.skipped.filter((r) => r.kind === "ingredient" || !left.has(r.recipe_id)),
    );
    setApplied(result);
    setStep("done");
  }

  // ----- rendering --------------------------------------------------------------------------
  const title =
    start !== undefined
      ? `Import from ${start.label}`
      : scope === "recipes"
        ? "Import recipes"
        : "Import ingredients";

  if (step === "source") {
    return (
      <ImportSourceStep
        title={title}
        sourceKind={sourceKind}
        books={books}
        loading={loading}
        error={error}
        onSourceKindChange={(kind) => {
          setSourceKind(kind);
          setError(null);
        }}
        onFile={(event) => void handleFile(event)}
        onBook={(book) => void handleBook(book)}
        onClose={onClose}
        {...(scope === "recipes" && {
          webForm: (
            <WebRecipeForm
              address={webAddress}
              onAddressChange={setWebAddress}
              onFound={handleWebRecipe}
            />
          ),
        })}
      />
    );
  }

  if (step === "scope") {
    return (
      <ImportScopeStep
        title={title}
        scope={scope}
        sourceLabel={chosen?.label ?? ""}
        items={items}
        picked={picked}
        onPickedChange={setPicked}
        onBack={() => setStep("source")}
        onNext={continueFromScope}
        onClose={onClose}
      />
    );
  }

  if (step === "options") {
    return (
      <ImportOptionsStep
        title={title}
        scope={scope}
        folders={folders}
        hasFolders={(bundle?.recipe_folders.length ?? 0) > 0}
        folderId={folderId}
        newFolderName={newFolderName}
        folderMode={folderMode}
        onMatch={onMatch}
        onFolderIdChange={setFolderId}
        onNewFolderNameChange={setNewFolderName}
        onFolderModeChange={setFolderMode}
        onMatchChange={setOnMatch}
        onBack={() =>
          start !== undefined ? onClose() : setStep(chosen?.source === null ? "source" : "scope")
        }
        onNext={continueFromOptions}
        onClose={onClose}
      >
        <ImportAiOptions
          linked={offerAi}
          choice={aiChoice}
          onFailure={({ server, reason }) => reportFailure(server, reason)}
          useAi={useAi}
          organize={organize}
          interpret={interpret}
          containers={inferContainers}
          canInterpret={scope === "recipes"}
          onUseAiChange={setUseAi}
          onOrganizeChange={setOrganize}
          onInterpretChange={setInterpret}
          onContainersChange={setInferContainers}
          onRecheck={recheckAi}
        />
      </ImportOptionsStep>
    );
  }

  if (step === "ai" && aiRun !== null) {
    const meta = getBookMeta(doc);
    return (
      <ImportAiProgress
        title={title}
        work={aiWork}
        ai={aiServers.aiFor(aiRun.server)}
        jobs={aiRun.jobs}
        onFailure={(message) => reportAiFailure(aiRun.server, message)}
        book={{ id: meta?.id ?? "", ...(meta?.name !== undefined && { name: meta.name }) }}
        onDone={(found) => {
          setSuggestions({
            ...found,
            parents: found.parents && [...phraseMerges, ...found.parents],
          });
          setStep("preview");
        }}
        onBack={() => setStep("options")}
        onSkip={() => setStep("preview")}
        onClose={onClose}
      />
    );
  }

  if (step === "preview") {
    return (
      <ImportPreviewStep
        title={title}
        plan={plan}
        hasKitchenware={
          (bundle?.ingredients.length ?? 0) > 0 || (bundle?.containers.length ?? 0) > 0
        }
        overwriteKitchenware={overwriteKitchenware}
        suggestionRows={preview?.suggestionRows?.parents ?? null}
        instructionRows={preview?.suggestionRows?.instructions ?? []}
        containerRows={preview?.suggestionRows?.containers ?? []}
        skippedRows={preview?.skippedRows ?? []}
        rejected={rejected}
        existingNames={preview?.existingNames ?? []}
        hasRecipes={(bundle?.recipes.length ?? 0) > 0}
        onMatch={onMatch}
        recipeActions={recipeActions}
        onOverwriteChange={setOverwriteKitchenware}
        onToggleSuggestion={toggleSuggestion}
        onEditSuggestion={editSuggestion}
        onRecipeActionChange={(id, action) =>
          setRecipeActions((prev) => ({ ...prev, [id]: action }))
        }
        onBack={() =>
          setStep(
            scope === "ingredients" && !offerAi
              ? chosen?.source === null
                ? "source"
                : "scope"
              : "options",
          )
        }
        onImport={runImport}
        onClose={onClose}
      />
    );
  }

  // step === "done"
  const imported = applied?.rows.find((row) => row.entity === "recipe")?.recipe_id;
  return (
    <ImportDoneStep
      title={title}
      applied={applied}
      skipped={appliedSkipped}
      onOpen={
        onOpenRecipe !== undefined && imported !== undefined
          ? () => onOpenRecipe(imported)
          : undefined
      }
      onClose={onClose}
    />
  );
}
