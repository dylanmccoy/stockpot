import { useState, type ReactNode } from "react";
import { numberChangeText, type NumberChange } from "./api";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Select, TextArea } from "./parts/Field";
import { Section } from "./parts/Section";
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
  const [doing, setDoing] = useState<"check" | "save" | null>(null);

  const act = (kind: "check" | "save", action: () => Promise<void>) =>
    void run(async () => {
      setDoing(kind);
      await action();
    }).finally(() => setDoing(null));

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
      <Section title={`Export ${format.toUpperCase()}`}>
        <p className="max-w-text">
          Portable Interchange v1 document for{" "}
          <strong className="font-bold">{recipeTitle ?? "recipe"}</strong>.
          Private history and observations are excluded.
        </p>
        <TextArea
          label={`Exported ${format.toUpperCase()}`}
          look="code"
          className="w-full"
          readOnly
          rows={16}
          value={content}
        />
        {statusMessage && <p role="status">{statusMessage}</p>}
        <div className="flex flex-wrap gap-2">
          <Button look="main" onClick={() => void handleCopy()}>
            Copy
          </Button>
          <Button onClick={handleDownload}>Download .{format}</Button>
          <Button onClick={onCancel}>Close</Button>
        </div>
      </Section>
    );
  }

  const canApprove = Boolean(
    preview?.valid && !preview.conflict && !conflictMessage,
  );
  const summary = preview?.valid && preview.summary;

  return (
    <Section
      title={mode === "import" ? "Import YAML or JSON" : "Edit YAML or JSON"}
    >
      <p className="max-w-text">
        {mode === "import"
          ? "Creates a new recipe and remaps all IDs and internal references into a fresh namespace."
          : "Edits this recipe in place. Existing IDs are preserved across reorders; formatting-only changes create no revision."}
      </p>
      <Select
        label="Format"
        value={format}
        disabled={busy}
        onChange={(e) => {
          setFormat(e.target.value as InterchangeFormat);
          resetPreview();
        }}
      >
        <option value="yaml">YAML</option>
        <option value="json">JSON</option>
      </Select>
      <TextArea
        label={`Recipe ${format.toUpperCase()} document`}
        look="code"
        className="w-full"
        rows={16}
        disabled={busy}
        spellCheck={false}
        value={content}
        onChange={(e) => {
          setContent(e.target.value);
          resetPreview();
        }}
      />

      {(conflictMessage || archivedMessage) && (
        <Card role="alert" tone="bad" className="w-full p-4 font-semibold">
          {conflictMessage || archivedMessage}
        </Card>
      )}

      {errors.length > 0 && (
        <Card role="alert" tone="bad" className="grid w-full gap-2 p-4">
          <strong className="font-bold text-bad">
            Validation issues ({errors.length})
          </strong>
          <Issues items={errors} />
        </Card>
      )}

      {!!preview?.broken_links?.length && (
        <Card
          role="region"
          aria-label="Links this edit breaks"
          tone="bad"
          className="grid w-full gap-2 p-4"
        >
          <strong className="font-bold">Links this edit breaks</strong>
          <Points>
            {preview.broken_links.map((link, index) => (
              <li key={index}>{link}</li>
            ))}
          </Points>
        </Card>
      )}

      {summary && (
        <Card role="status" tone="good" className="grid w-full gap-2 p-4">
          <strong className="font-bold">Preview ready: {summary.title}</strong>
          {!!summary.unlinked_components_count && (
            <p>
              Linked recipes to relink after saving:{" "}
              {summary.unlinked_components_count}
            </p>
          )}
          <Points>
            {isEditSummary(summary) ? (
              <>
                <li>
                  {summary.unchanged
                    ? "No changes detected — approving will not create a new revision."
                    : "Changes ready to save as a new revision."}
                </li>
                <li>{moved("Ingredient groups", summary.ingredient_groups)}</li>
                <li>{moved("Ingredients", summary.ingredients)}</li>
                <li>
                  {moved("Instruction groups", summary.instruction_groups)}
                </li>
                <li>{moved("Steps", summary.steps)}</li>
                {summary.number_changes?.map((change) => (
                  <li key={change.field}>{numberChangeText(change)}</li>
                ))}
              </>
            ) : (
              <>
                <li>
                  Ingredient groups: {summary.ingredient_groups_count},
                  Ingredients: {summary.ingredients_count}
                </li>
                <li>
                  Instruction groups: {summary.instruction_groups_count}, Steps:{" "}
                  {summary.steps_count}
                </li>
                <li>
                  Fresh IDs to assign: {summary.remapped_ids_count} remapped
                </li>
              </>
            )}
            {summary.unresolved_count > 0 && (
              <li>
                Unresolved lines: {summary.unresolved_count} (excluded from
                calculations)
              </li>
            )}
          </Points>
        </Card>
      )}

      {!preview && !busy && !errors.length && (
        <p>Validate the preview first. Only then can you approve it.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          look={canApprove ? "plain" : "main"}
          disabled={busy}
          busy={doing === "check" && "Checking…"}
          onClick={() => act("check", validate)}
        >
          Validate preview
        </Button>
        <Button
          look="main"
          disabled={busy || !canApprove}
          busy={doing === "save" && "Saving…"}
          onClick={() => act("save", approve)}
        >
          {mode === "import" ? "Approve import" : "Approve save"}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Section>
  );
}

const moved = (name: string, { kept, added, removed }: DiffCounts) =>
  `${name}: ${kept} kept, ${added} added, ${removed} removed`;

export const Points = ({ children }: { children: ReactNode }) => (
  <ul className="grid list-disc gap-1 pl-5">{children}</ul>
);

/** What is wrong in a document: where, what and how to put it right. */
export const Issues = ({
  items,
}: {
  items: Array<Omit<InterchangeErrorItem, "hint"> & { hint?: string }>;
}) => (
  <Points>
    {items.map((item, index) => (
      <li key={index}>
        <code className="font-mono text-sm">{item.path}</code>: {item.message}
        {item.hint && (
          <span className="block text-quiet">Hint: {item.hint}</span>
        )}
      </li>
    ))}
  </Points>
);
