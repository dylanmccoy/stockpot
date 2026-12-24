import { useState } from "react";
import { numberChangeText, type NumberChange } from "./api";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";

export type InterchangeFormat = "yaml" | "json";
export type InterchangeErrorItem = {
  path: string;
  message: string;
  hint: string;
};

type ImportSummary = {
  title: string;
  ingredient_groups_count: number;
  ingredients_count: number;
  instruction_groups_count: number;
  steps_count: number;
  unresolved_count: number;
  remapped_ids_count: number;
  unlinked_components_count?: number;
};

type DiffCounts = { added: number; removed: number; kept: number };

type EditSummary = {
  title: string;
  unchanged: boolean;
  ingredient_groups: DiffCounts;
  ingredients: DiffCounts;
  instruction_groups: DiffCounts;
  steps: DiffCounts;
  number_changes?: NumberChange[];
  unresolved_count: number;
  unlinked_components_count?: number;
};

type PreviewResponse = {
  valid: boolean;
  errors: InterchangeErrorItem[];
  mode?: "import" | "edit";
  summary?: ImportSummary | EditSummary;
  conflict?: boolean;
  current_revision?: string;
  broken_links?: string[];
};

export type InterchangePanelProps<TRecipe> = {
  mode: "import" | "edit" | "export";
  initialFormat: InterchangeFormat;
  initialContent: string;
  recipeId?: string;
  baseRevision?: string;
  recipeTitle?: string;
  onSaved: (recipe: TRecipe) => Promise<void>;
  onCancel: () => void;
};

function isEditSummary(
  summary: ImportSummary | EditSummary,
): summary is EditSummary {
  return "unchanged" in summary;
}

export function InterchangePanel<TRecipe>({
  mode,
  initialFormat,
  initialContent,
  recipeId,
  baseRevision,
  recipeTitle,
  onSaved,
  onCancel,
}: InterchangePanelProps<TRecipe>) {
  const [format, setFormat] = useState<InterchangeFormat>(initialFormat);
  const [content, setContent] = useState(initialContent);
  const [errors, setErrors] = useState<InterchangeErrorItem[]>([]);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [conflictMessage, setConflictMessage] = useState("");
  const [archivedMessage, setArchivedMessage] = useState("");
  const { read, write, run, busy } = usePanelRequest();

  function resetPreview() {
    setPreview(null);
    setErrors([]);
    setConflictMessage("");
    setArchivedMessage("");
    setStatusMessage("");
  }

  async function validate() {
    setErrors([]);
    setConflictMessage("");
    setArchivedMessage("");
    setStatusMessage("");
    try {
      const result = await read<PreviewResponse>("/interchange/preview", {
        format,
        content,
        mode,
        recipe_id: mode === "edit" ? (recipeId ?? null) : null,
        base_revision: mode === "edit" ? (baseRevision ?? null) : null,
      });
      if (!result) return;
      setPreview(result);
      setErrors(result.errors ?? []);
      if (result.conflict) {
        setConflictMessage(
          "This recipe changed since you opened it. Your edits are preserved. Cancel and reopen the latest revision to merge.",
        );
      }
    } catch (err) {
      setPreview(null);
      setErrors([
        {
          path: "$",
          message: errorText(err),
          hint: "Check your input and try again.",
        },
      ]);
    }
  }

  async function approve() {
    setErrors([]);
    setConflictMessage("");
    setArchivedMessage("");
    setStatusMessage("");
    try {
      let saved: TRecipe | null;
      if (mode === "import") {
        saved = await write<TRecipe>("/interchange/import", "POST", {
          format,
          content,
        });
      } else {
        if (!recipeId || !baseRevision) {
          setErrors([
            {
              path: "$",
              message: "Missing recipe identity or base revision.",
              hint: "Cancel and reopen the recipe before saving changes.",
            },
          ]);
          return;
        }
        saved = await write<TRecipe>(
          `/recipes/${recipeId}/interchange`,
          "PUT",
          {
            format,
            content,
            base_revision: baseRevision,
          },
        );
      }
      if (saved) await onSaved(saved);
    } catch (err: unknown) {
      const why = whyRefused(err);
      if (why?.stale) {
        setConflictMessage(
          "This recipe changed. Your edits are preserved. Reopen the latest version to continue.",
        );
      } else if (why?.code === "recipe_archived") {
        setArchivedMessage(why.message);
      } else if (why?.errors) {
        setErrors(why.errors);
      } else {
        setErrors([
          {
            path: "$",
            message: errorText(err),
            hint: "Review your input and try again.",
          },
        ]);
      }
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(content);
      setStatusMessage("Copied to clipboard.");
    } catch {
      setStatusMessage(
        "Clipboard unavailable. Select and copy the text manually.",
      );
    }
  }

  function handleDownload() {
    const ext = format === "yaml" ? "yaml" : "json";
    const mime = format === "yaml" ? "application/x-yaml" : "application/json";
    const slug = (recipeTitle || "recipe")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `${slug || "recipe"}.${ext}`;
    window.document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatusMessage(`Downloaded ${link.download}.`);
  }

  if (mode === "export") {
    return (
      <section aria-label={`Export ${format.toUpperCase()}`}>
        <h2>Export {format.toUpperCase()}</h2>
        <p>
          Portable Interchange v1 document for{" "}
          <strong>{recipeTitle ?? "recipe"}</strong>. Private history and
          observations are excluded.
        </p>
        <label>
          Exported {format.toUpperCase()}
          <textarea
            className="interchange-editor"
            readOnly
            rows={16}
            value={content}
          />
        </label>
        {statusMessage && <p role="status">{statusMessage}</p>}
        <div className="interchange-actions">
          <button type="button" onClick={() => void handleCopy()}>
            Copy
          </button>
          <button type="button" onClick={handleDownload}>
            Download .{format}
          </button>
          <button type="button" onClick={onCancel}>
            Close
          </button>
        </div>
      </section>
    );
  }

  const canApprove = Boolean(
    preview?.valid && !preview.conflict && !conflictMessage,
  );

  return (
    <section
      aria-label={
        mode === "import" ? "Import YAML or JSON" : "Edit YAML or JSON"
      }
    >
      <h2>{mode === "import" ? "Import YAML or JSON" : "Edit YAML or JSON"}</h2>
      <p>
        {mode === "import"
          ? "Creates a new recipe and remaps all IDs and internal references into a fresh namespace."
          : "Edits this recipe in place. Existing IDs are preserved across reorders; formatting-only changes create no revision."}
      </p>
      <label>
        Format
        <select
          value={format}
          disabled={busy}
          onChange={(e) => {
            setFormat(e.target.value as InterchangeFormat);
            resetPreview();
          }}
        >
          <option value="yaml">YAML</option>
          <option value="json">JSON</option>
        </select>
      </label>
      <label>
        Recipe {format.toUpperCase()} document
        <textarea
          className="interchange-editor"
          rows={16}
          disabled={busy}
          spellCheck={false}
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            resetPreview();
          }}
        />
      </label>

      {(conflictMessage || archivedMessage) && (
        <p role="alert" className="interchange-conflict">
          {conflictMessage || archivedMessage}
        </p>
      )}

      {errors.length > 0 && (
        <div role="alert" className="interchange-errors">
          <strong>Validation issues ({errors.length})</strong>
          <ul>
            {errors.map((err, index) => (
              <li key={`${err.path}-${index}`}>
                <code>{err.path}</code>: {err.message}{" "}
                <span className="interchange-hint">Hint: {err.hint}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!!preview?.broken_links?.length && (
        <section
          aria-label="Links this edit breaks"
          className="interchange-conflict"
        >
          <strong>Links this edit breaks</strong>
          <ul>
            {preview.broken_links.map((link, index) => (
              <li key={index}>{link}</li>
            ))}
          </ul>
        </section>
      )}

      {preview?.valid && preview.summary && (
        <div role="status" className="interchange-preview">
          <strong>Preview ready: {preview.summary.title}</strong>
          {!!preview.summary.unlinked_components_count && (
            <p>
              Linked recipes to relink after saving:{" "}
              {preview.summary.unlinked_components_count}
            </p>
          )}
          {isEditSummary(preview.summary) ? (
            <ul>
              <li>
                {preview.summary.unchanged
                  ? "No changes detected — approving will not create a new revision."
                  : "Changes ready to save as a new revision."}
              </li>
              <li>
                Ingredient groups: {preview.summary.ingredient_groups.kept}{" "}
                kept, {preview.summary.ingredient_groups.added} added,{" "}
                {preview.summary.ingredient_groups.removed} removed
              </li>
              <li>
                Ingredients: {preview.summary.ingredients.kept} kept,{" "}
                {preview.summary.ingredients.added} added,{" "}
                {preview.summary.ingredients.removed} removed
              </li>
              <li>
                Instruction groups: {preview.summary.instruction_groups.kept}{" "}
                kept, {preview.summary.instruction_groups.added} added,{" "}
                {preview.summary.instruction_groups.removed} removed
              </li>
              <li>
                Steps: {preview.summary.steps.kept} kept,{" "}
                {preview.summary.steps.added} added,{" "}
                {preview.summary.steps.removed} removed
              </li>
              {preview.summary.number_changes?.map((change) => (
                <li key={change.field}>{numberChangeText(change)}</li>
              ))}
              {preview.summary.unresolved_count > 0 && (
                <li>
                  Unresolved lines: {preview.summary.unresolved_count} (excluded
                  from calculations)
                </li>
              )}
            </ul>
          ) : (
            <ul>
              <li>
                Ingredient groups: {preview.summary.ingredient_groups_count},
                Ingredients: {preview.summary.ingredients_count}
              </li>
              <li>
                Instruction groups: {preview.summary.instruction_groups_count},
                Steps: {preview.summary.steps_count}
              </li>
              <li>
                Fresh IDs to assign: {preview.summary.remapped_ids_count}{" "}
                remapped
              </li>
              {preview.summary.unresolved_count > 0 && (
                <li>
                  Unresolved lines: {preview.summary.unresolved_count} (excluded
                  from calculations)
                </li>
              )}
            </ul>
          )}
        </div>
      )}

      {statusMessage && <p role="status">{statusMessage}</p>}

      <div className="interchange-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(validate)}
        >
          Validate preview
        </button>
        <button
          type="button"
          disabled={busy || !canApprove}
          onClick={() => void run(approve)}
        >
          {mode === "import" ? "Approve import" : "Approve save"}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
