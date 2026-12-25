import { useState, type ReactNode } from "react";
import {
  factsText,
  groupTitle,
  updateLineGroup,
  type Document,
  type Recipe,
} from "./api";
import { ComponentLinks } from "./ComponentLinks";
import { DiagramConnections } from "./DiagramConnections";
import { LayoutDiscards } from "./DiagramLayout";
import { EngineeringEditor } from "./EngineeringEditor";
import { IngredientReview } from "./IngredientReview";
import { useMode } from "./mode";

type Props = {
  /** The saved recipe being edited, or null for a new one. */
  recipe: Recipe | null;
  document: Document;
  /** A newer saved revision the draft must be reviewed against. */
  latest: Recipe | null;
  reason: string;
  busy: boolean;
  /** Whether the draft is kept in this tab. */
  stored: boolean;
  /** The group promotion control, which saves through the page. */
  promote: ReactNode;
  onChange: (document: Document) => void;
  onReason: (reason: string) => void;
  onError: (message: string) => void;
  onKeepDraft: () => void;
  onSave: () => void;
  onCancel: () => void;
};

const NUMBERS = [
  { field: "servings", label: "Servings", max: 1000 },
  { field: "total_minutes", label: "Total time (minutes)", max: 10080 },
] as const;

export function RecipeEditor({
  recipe,
  document,
  latest,
  reason,
  busy,
  stored,
  promote,
  onChange,
  onReason,
  onError,
  onKeepDraft,
  onSave,
  onCancel,
}: Props) {
  const { dev } = useMode();
  const [paste, setPaste] = useState<"ingredients" | "steps" | null>(null);
  const [lines, setLines] = useState("");

  function changeLine(
    field: "ingredients" | "steps",
    index: number,
    value: string,
  ) {
    const saved = recipe?.document[field].find(
      (line) => line.id && line.id === document[field][index].id,
    );
    onChange({
      ...document,
      [field]: document[field].map((line, i) => {
        if (i !== index) return line;
        const next = { ...line, text: value };
        // Nobody was sure about the old words, which says nothing about others.
        return saved?.unresolved
          ? { ...next, unresolved: value === saved.text }
          : next;
      }),
    });
  }
  function confirmLine(index: number) {
    onChange({
      ...document,
      ingredients: document.ingredients.map((line, i) =>
        i === index ? { ...line, unresolved: false } : line,
      ),
    });
    window.document.getElementById("ingredient-edit-" + index)?.focus();
  }
  function reviewBlocksChange() {
    if (!window.document.querySelector("[data-ingredient-review-open]"))
      return false;
    onError(
      "Apply or cancel the open ingredient review before moving or removing lines.",
    );
    return true;
  }
  function move(field: "ingredients" | "steps", index: number, offset: number) {
    if (reviewBlocksChange()) return;
    const lines = [...document[field]];
    [lines[index], lines[index + offset]] = [
      lines[index + offset],
      lines[index],
    ];
    onChange({ ...document, [field]: lines });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <h2>{recipe ? "Edit recipe" : "New recipe"}</h2>
      <label>
        Title
        <input
          required
          maxLength={300}
          value={document.title}
          onChange={(e) => onChange({ ...document, title: e.target.value })}
        />
      </label>
      {NUMBERS.map(({ field, label, max }) => (
        <label key={field}>
          {label}
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={max}
            step={1}
            value={document[field] ?? ""}
            onChange={(e) =>
              onChange({
                ...document,
                [field]: e.target.value === "" ? null : Number(e.target.value),
              })
            }
            // Scrolling the page would otherwise change the number.
            onWheel={(e) => e.currentTarget.blur()}
          />
        </label>
      ))}
      <label>
        Source measurement convention
        <select
          value={document.convention ?? ""}
          onChange={(e) =>
            onChange({
              ...document,
              convention: (e.target.value || null) as Document["convention"],
            })
          }
        >
          <option value="">Unknown</option>
          <option value="us_customary">US customary</option>
          <option value="metric">Metric</option>
          <option value="uk">UK imperial</option>
        </select>
      </label>
      {(["ingredients", "steps"] as const).map((field) => (
        <fieldset key={field}>
          <legend>{field === "ingredients" ? "Ingredients" : "Steps"}</legend>
          {document[field].map((line, index) => (
            <div key={line.id ?? "new-" + index}>
              <label>
                {field === "ingredients" ? "Ingredient" : "Step"} {index + 1}
                <textarea
                  id={
                    field === "ingredients"
                      ? "ingredient-edit-" + index
                      : undefined
                  }
                  required
                  value={line.text}
                  onChange={(e) => changeLine(field, index, e.target.value)}
                />
              </label>
              {field === "ingredients" && line.unresolved && (
                <p>
                  Nobody was sure about this line, so it counts for nothing.{" "}
                  <button
                    type="button"
                    aria-label={"This line is right: " + line.text}
                    onClick={() => confirmLine(index)}
                  >
                    This line is right
                  </button>
                </p>
              )}
              <label>
                Group (optional)
                <input
                  value={groupTitle(document, field, line)}
                  maxLength={300}
                  onChange={(e) =>
                    onChange(
                      updateLineGroup(document, field, index, e.target.value),
                    )
                  }
                />
              </label>
              {field === "ingredients" && (
                <IngredientReview
                  line={line}
                  onApply={(interpretation) =>
                    onChange({
                      ...document,
                      ingredients: document.ingredients.map((item, i) =>
                        i === index ? { ...item, interpretation } : item,
                      ),
                    })
                  }
                />
              )}
              <button
                type="button"
                disabled={index === 0}
                onClick={() => move(field, index, -1)}
              >
                Move up
              </button>
              <button
                type="button"
                disabled={index === document[field].length - 1}
                onClick={() => move(field, index, 1)}
              >
                Move down
              </button>
              <button
                type="button"
                onClick={() => {
                  if (reviewBlocksChange()) return;
                  const removed = document[field][index].id;
                  const graph = document.engineering;
                  const affected =
                    graph?.actions.filter((a) =>
                      field === "steps"
                        ? a.step_id === removed
                        : a.inputs.some(
                            (i) =>
                              i.source === "ingredient" &&
                              i.source_id === removed,
                          ),
                    ) ?? [];
                  const allocations = affected.flatMap((a) =>
                    a.inputs
                      .filter(
                        (i) =>
                          i.source === "ingredient" &&
                          (field === "steps" || i.source_id === removed),
                      )
                      .map(
                        (i) =>
                          a.label +
                          " · " +
                          (document.ingredients.find(
                            (l) => l.id === i.source_id,
                          )?.text ?? "missing ingredient"),
                      ),
                  );
                  if (
                    affected.length &&
                    !window.confirm(
                      "Affected actions: " +
                        affected.map((a) => a.label).join(", ") +
                        (allocations.length
                          ? "; allocations: " + allocations.join(", ")
                          : "") +
                        ". Keep as draft for repair?",
                    )
                  )
                    return;
                  onChange({
                    ...document,
                    ...(graph && affected.length
                      ? { engineering: { ...graph, complete: false } }
                      : {}),
                    [field]: document[field].filter((_, i) => i !== index),
                  });
                }}
              >
                Remove
              </button>
            </div>
          ))}
          {paste === field ? (
            <div data-pasted-lines={lines.trim() ? "true" : undefined}>
              <label>
                One item per line
                <textarea
                  value={lines}
                  onChange={(e) => setLines(e.target.value)}
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  onChange({
                    ...document,
                    [field]: [
                      ...document[field],
                      ...lines
                        .split(/\r?\n/)
                        .filter((l) => l.trim())
                        .map((text) => ({ id: null, text })),
                    ],
                  });
                  setLines("");
                  setPaste(null);
                }}
              >
                Insert lines
              </button>
              <button
                type="button"
                onClick={() => {
                  setLines("");
                  setPaste(null);
                }}
              >
                Cancel paste
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setPaste(field)}>
              Paste {field}
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              onChange({
                ...document,
                [field]: [...document[field], { id: null, text: "" }],
              })
            }
          >
            Add {field === "ingredients" ? "ingredient" : "step"}
          </button>
        </fieldset>
      ))}
      {latest && (
        <section aria-label="Latest saved revision">
          <h3>Latest saved revision {latest.number}</h3>
          <p>{latest.document.title}</p>
          <p>{factsText(latest.document)}</p>
          <h4>Ingredients</h4>
          <ul>
            {latest.document.ingredients.map((line) => {
              const label = groupTitle(latest.document, "ingredients", line);
              return (
                <li key={line.id}>
                  {label && <strong>{label} · </strong>}
                  {line.text}
                </li>
              );
            })}
          </ul>
          <h4>Steps</h4>
          <ol>
            {latest.document.steps.map((line) => {
              const label = groupTitle(latest.document, "steps", line);
              return (
                <li key={line.id}>
                  {label && <strong>{label} · </strong>}
                  {line.text}
                </li>
              );
            })}
          </ol>
          <button type="button" onClick={onKeepDraft}>
            Keep my draft against this revision
          </button>
        </section>
      )}
      {/* The draft keeps the diagram whole, also while its tools are hidden. */}
      {dev && (
        <>
          <DiagramConnections
            document={document}
            saved={recipe?.document}
            onChange={onChange}
          />
          <EngineeringEditor document={document} onChange={onChange} />
        </>
      )}
      {recipe && (
        <LayoutDiscards
          key={"layouts:" + recipe.id}
          recipeId={recipe.id}
          document={document}
        />
      )}
      <ComponentLinks
        key={recipe?.id ?? "new"}
        document={document}
        recipeId={recipe?.id}
        onChange={onChange}
        promote={
          dev && (
            <fieldset disabled={busy} className="session">
              {promote}
            </fieldset>
          )
        }
      />
      <label>
        Revision reason (optional)
        <input value={reason} onChange={(e) => onReason(e.target.value)} />
      </label>
      {(latest || stored) && (
        <p role="status">
          {latest
            ? "Unsynced draft needs revision review."
            : "Draft changes are stored in this tab until saved."}
        </p>
      )}
      {!stored && (
        <p role="alert">
          This tab cannot keep a copy. Your latest changes will be lost if you
          leave, reload or close this page.
        </p>
      )}
      <button disabled={busy || !!latest}>
        {busy ? "Saving…" : "Save recipe"}
      </button>
      {/* A save on its way cannot be taken back. */}
      <button type="button" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
