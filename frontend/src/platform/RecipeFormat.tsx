import { useEffect, useRef, useState, type ReactNode } from "react";
import { request, RequestError, type Line, type Recipe } from "./api";
import {
  EngineeringTable,
  formatAmount,
  sumAmounts,
  toNumber,
  type PlanNote,
  type ScaledInput,
} from "./EngineeringTable";
import { VerticalStages } from "./VerticalStages";
import { QuickQuantity } from "./QuickQuantity";
import { traceIngredient, type Selection } from "./diagram";
import "./RecipeFormat.css";

type Format = "traditional" | "engineering";
type ViewPreference = {
  version: number;
  format: Format;
  recipe_id?: string;
  recipe_override?: Format | null;
  effective?: Format;
};
export type CookPlanView = {
  revision_id: string;
  scale?: string;
  engineering_inputs?: ScaledInput[];
  requirements?: Array<{
    line_id: string;
    food: string;
    display: string;
    estimated?: boolean;
    included: boolean;
    scale_factor: string;
    selection: {
      choice_id: string;
      substitute: string | null;
      substitution_factor: string;
    };
    choices: Array<{ id: string; food?: string }>;
  }>;
};
type PendingWrite = { operation_id: string; body: Record<string, unknown> };

const LABEL: Record<Format, string> = {
  traditional: "Traditional",
  engineering: "Engineering",
};
type LayoutChoice = "auto" | "table" | "vertical";

function useNarrowLayout() {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 47.99rem)").matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(max-width: 47.99rem)");
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
}

const session = () => sessionStorage.getItem("platform-token");
const viewPath = (recipeId: string) =>
  "/preferences/recipe-view?recipe_id=" + encodeURIComponent(recipeId);

/** What the reader's plan changes, by ingredient line. Unchanged lines have no entry. */
function planNotes(recipe: Recipe, plan: CookPlanView) {
  const notes = new Map<string, PlanNote[]>();
  const add = (line: string, note: PlanNote) =>
    notes.set(line, [...(notes.get(line) ?? []), note]);
  const requirements = plan.requirements ?? [];
  const count = (line: string) =>
    requirements.filter((r) => r.line_id === line).length;
  for (const req of requirements) {
    const original = req.choices[0];
    const { substitute, choice_id, substitution_factor } = req.selection;
    if (!req.included)
      add(req.line_id, {
        text: count(req.line_id) > 1 ? "Omitted " + req.food : "Omitted",
        omitted: true,
        factor: "1",
      });
    else if (
      substitute ||
      choice_id !== original?.id ||
      (original?.food && req.food !== original.food) ||
      toNumber(req.scale_factor) !== 1
    )
      add(req.line_id, {
        text:
          (req.estimated ? "Approximately " : "") +
          req.display +
          " " +
          req.food +
          (substitute ? " (substitute)" : ""),
        factor: substitute ? substitution_factor : "1",
      });
  }
  const scale = plan.scale ?? "1";
  const totals = recipe.document.engineering?.totals ?? [];
  for (const line of recipe.document.ingredients) {
    if (!line.id || count(line.id)) continue;
    const total = totals.find((t) => t.ingredient_id === line.id);
    const parts = (plan.engineering_inputs ?? []).filter(
      (i) => i.source === "ingredient" && i.source_id === line.id,
    );
    if (
      total &&
      parts.length &&
      parts.every((i) => i.resolved_quantity !== null)
    ) {
      const amount = formatAmount(
        sumAmounts(parts.map((i) => i.resolved_quantity!)),
        total.unit,
      );
      if (
        toNumber(scale) !== 1 ||
        amount !== formatAmount(total.quantity, total.unit)
      ) {
        add(line.id, { text: amount, factor: "1" });
      }
    } else if (toNumber(scale) !== 1) {
      add(line.id, {
        text:
          total && !parts.length
            ? formatAmount(total.quantity, total.unit, scale)
            : "Not scaled, amount not recognised",
        factor: "1",
      });
    }
  }
  return notes;
}

/**
 * Chooses the recipe presentation. Switching is temporary; only the save buttons
 * write a preference. The cooking plan is read, never changed.
 */
export function RecipeFormat({
  recipe,
  plan,
  onUnauthorized,
  onRepair,
  onRecipeRefresh,
  children,
}: {
  recipe: Recipe;
  /** The open cooking plan's current choices, saved or previewed. */
  plan?: CookPlanView | null;
  onUnauthorized: () => void;
  onRepair?: () => void;
  onRecipeRefresh?: () => void;
  children: (planNote: (lineId: string) => ReactNode) => ReactNode;
}) {
  const graph = recipe.document.engineering;
  const [view, setView] = useState<ViewPreference | null>(null);
  const [temporary, setTemporary] = useState<Format | null>(null);
  // Reading state only: layout, trace and collapsed groups reset per recipe.
  const [layoutChoice, setLayoutChoice] = useState<LayoutChoice>("auto");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const narrow = useNarrowLayout();
  useEffect(() => {
    setSelection(null);
    setCollapsed(new Set());
  }, [recipe.revision_id]);
  const [savedPlan, setSavedPlan] = useState<CookPlanView | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Keep the latest callback without re-running the loaders on every parent render.
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  // Bumped when the recipe changes; responses from an older generation are dropped.
  const generation = useRef(0);

  // A response counts only for the recipe and session that asked for it.
  const guard = () => {
    const mine = generation.current;
    const token = session();
    return () => mine === generation.current && token === session();
  };

  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );

  function loadView() {
    const live = guard();
    setLoadFailed(false);
    return request<ViewPreference>(viewPath(recipe.id)).then(
      (v) => {
        if (live()) setView(v);
      },
      (e: unknown) => {
        if (!live()) return;
        if (e instanceof RequestError && e.status === 401)
          unauthorized.current();
        else setLoadFailed(true);
      },
    );
  }

  useEffect(() => {
    generation.current++;
    setView(null);
    setTemporary(null);
    setLayoutChoice("auto");
    setSelection(null);
    setCollapsed(new Set());
    setMessage("");
    setPending(null);
    setBusy(false);
    void loadView();
    // loadView reads only the recipe id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.id]);

  useEffect(() => {
    setSavedPlan(null);
    if (!graph) return;
    let current = true;
    const signedIn = guard();
    const live = () => current && signedIn();
    request<CookPlanView>(
      "/recipes/" + encodeURIComponent(recipe.id) + "/cook-plan",
    ).then(
      (p) => {
        if (live()) setSavedPlan(p);
      },
      (e: unknown) => {
        if (!live()) return;
        if (e instanceof RequestError && e.status === 401)
          unauthorized.current();
        else setMessage("Your cooking plan could not load.");
      },
    );
    return () => {
      current = false;
    };
  }, [recipe.id, recipe.revision_id, !!graph]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = temporary ?? view?.effective ?? "traditional";
  useEffect(() => {
    if (shown !== "engineering") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setSelection(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown]);

  if (!graph) return <>{children(() => null)}</>;

  const current = plan ?? savedPlan;
  const applies = current?.revision_id === recipe.revision_id;
  const notes = current && applies ? planNotes(recipe, current) : undefined;
  const planNote = (lineId: string) =>
    notes?.get(lineId)?.map((note) => (
      <span key={note.text} className="plan-note">
        {"Plan: " + note.text}
      </span>
    ));
  const stale = current && !applies && (
    <p>
      Your saved plan is for an earlier revision, so amounts show the recipe as
      written.
    </p>
  );

  if (!graph.complete) {
    return (
      <>
        <p role="status">
          Draft graph: traditional prose is shown.{" "}
          {onRepair ? (
            <a
              className="repair-link"
              href="#engineering-actions"
              onClick={(e) => {
                e.preventDefault();
                onRepair();
              }}
            >
              Repair the links in the editor
            </a>
          ) : (
            "Restore the recipe to repair its links."
          )}
        </p>
        {message && <p role="status">{message}</p>}
        {stale}
        {children(planNote)}
      </>
    );
  }

  const effectiveLayout: "table" | "vertical" =
    layoutChoice === "auto" ? (narrow ? "vertical" : "table") : layoutChoice;
  const toggleGroup = (groupId: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  const clearTrace = () => {
    const prev = selection;
    setSelection(null);
    if (!prev) return;
    const selector =
      prev.kind === "ingredient"
        ? `[data-ingredient-control="${CSS.escape(prev.id)}"]`
        : `[data-reference-use="${CSS.escape(`${prev.source}:${prev.id}:${prev.actionId}:${prev.position}`)}"]`;
    (
      (document.querySelector(selector) as HTMLElement | null) ??
      (document.querySelector(
        'button[aria-label^="Trace "]',
      ) as HTMLElement | null)
    )?.focus();
  };
  const traceStatus = (() => {
    if (!selection || !graph) return null;
    if (selection.kind === "ingredient") {
      const line = recipe.document.ingredients.find(
        (l) => l.id === selection.id,
      );
      const actions = [...traceIngredient(graph, selection.id)];
      const order = new Map(graph.actions.map((a, i) => [a.id, i]));
      actions.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      return {
        text: `Tracing ${line?.text ?? "ingredient"}${actions.length ? " · " + actions.map((id) => graph.actions.find((a) => a.id === id)?.label).join(", ") : ""}`,
      };
    }
    const use = graph.actions.find((a) => a.id === selection.actionId);
    const input = use?.inputs[selection.position];
    const declared = graph.actions
      .flatMap((a) => a.outputs)
      .find((o) => o.id === selection.id)?.reference;
    const reference =
      declared ??
      input?.reference ??
      use?.inputs.find((i) => i.source_id === selection.id)?.reference;
    const sourceLabel =
      selection.source === "output"
        ? (graph.actions.find((a) =>
            a.outputs.some((o) => o.id === selection.id),
          )?.label ??
          graph.actions
            .flatMap((a) => a.outputs)
            .find((o) => o.id === selection.id)?.label ??
          "output")
        : recipe.document.ingredients.find((l) => l.id === selection.id)?.text;
    return {
      text: `Tracing [${reference ?? "reference"}] · ${sourceLabel ?? "source"} to ${use?.label ?? "use"}`,
    };
  })();

  async function save(body: Record<string, unknown>, operation_id: string) {
    const live = guard();
    setBusy(true);
    setMessage("");
    try {
      const next = await request<ViewPreference>(
        "/preferences/recipe-view",
        "PUT",
        { ...body, operation_id },
      );
      if (!live()) return;
      setPending(null);
      setView((old) => {
        const override =
          "recipe_id" in body
            ? (body.recipe_format as Format | null)
            : (old?.recipe_override ?? null);
        return {
          version: next.version,
          format: next.format,
          recipe_override: override,
          effective: override ?? next.format,
        };
      });
      // Clearing restores the default; other saves keep what the reader sees.
      if (body.recipe_format === null) setTemporary(null);
    } catch (e) {
      if (!live()) return;
      if (e instanceof RequestError && e.status === 401) unauthorized.current();
      else if (e instanceof RequestError && e.status === 409) {
        setPending(null);
        setTemporary(shown);
        setMessage(
          "Preferences changed elsewhere. Your current view is kept; save again to apply it.",
        );
        setView(null);
        await loadView();
      } else {
        setPending({ operation_id, body });
        setMessage("Save failed. Retry sends the same change.");
      }
    } finally {
      if (live()) setBusy(false);
    }
  }

  const write = (body: Record<string, unknown>) => {
    if (view)
      void save({ version: view.version, ...body }, crypto.randomUUID());
  };
  const temporaryOnly = !!view && shown !== (view?.effective ?? "traditional");

  return (
    <>
      <div role="group" aria-label="Recipe format" className="format-switch">
        {(["traditional", "engineering"] as const).map((format) => (
          <button
            key={format}
            type="button"
            aria-pressed={shown === format}
            disabled={busy || (!view && !loadFailed)}
            onClick={() => {
              setTemporary(format);
              setMessage("");
            }}
          >
            {LABEL[format]}
          </button>
        ))}
        <button
          type="button"
          disabled={!view || busy || view.recipe_override === shown}
          onClick={() => write({ recipe_id: recipe.id, recipe_format: shown })}
        >
          Save for this recipe
        </button>
        <button
          type="button"
          disabled={!view || busy || view.format === shown}
          onClick={() => write({ format: shown })}
        >
          Make this my default
        </button>
        {view?.recipe_override && (
          <button
            type="button"
            disabled={busy}
            onClick={() => write({ recipe_id: recipe.id, recipe_format: null })}
          >
            Clear saved view for this recipe
          </button>
        )}
        {pending && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(pending.body, pending.operation_id)}
          >
            Retry save
          </button>
        )}
        {loadFailed && (
          <button type="button" onClick={loadView}>
            Reload preference
          </button>
        )}
      </div>
      <p className="format-hint">
        {busy
          ? "Saving or refreshing your preference…"
          : !view
            ? loadFailed
              ? "Your saved view could not load, so saving is unavailable."
              : "Loading your saved view…"
            : [
                view.recipe_override
                  ? "Saved for this recipe: " +
                    LABEL[view.recipe_override] +
                    "."
                  : "No view saved for this recipe.",
                "Your default: " + LABEL[view.format] + ".",
                view.recipe_override === shown &&
                  LABEL[shown] + " is already saved for this recipe.",
                view.format === shown &&
                  LABEL[shown] + " is already your default.",
              ]
                .filter(Boolean)
                .join(" ")}
      </p>
      {(message || temporaryOnly) && (
        <p role="status">
          {[
            message,
            temporaryOnly &&
              "Showing " +
                LABEL[shown] +
                " for this reading only. Reload restores your saved view.",
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      )}
      {stale}
      {shown === "engineering"
        ? (() => {
            const quantityControl = onRecipeRefresh
              ? (line: Line, index: number) =>
                  !line.unresolved &&
                  !line.interpretation?.needs_review &&
                  (!line.interpretation?.source_text ||
                    line.interpretation.source_text === line.text) &&
                  !!line.interpretation?.requirements.length ? (
                    <QuickQuantity
                      key={recipe.revision_id + ":" + line.id}
                      line={line}
                      index={index}
                      recipe={recipe}
                      onUnauthorized={onUnauthorized}
                      onRefresh={onRecipeRefresh}
                    />
                  ) : null
              : undefined;
            return (
              <>
                <div role="group" aria-label="Layout" className="layout-switch">
                  {(["auto", "table", "vertical"] as LayoutChoice[]).map(
                    (choice) => (
                      <button
                        key={choice}
                        type="button"
                        aria-pressed={layoutChoice === choice}
                        onClick={() => setLayoutChoice(choice)}
                      >
                        {choice === "auto"
                          ? "Auto"
                          : choice === "table"
                            ? "Table"
                            : "Vertical"}
                      </button>
                    ),
                  )}
                </div>
                {(recipe.document.ingredient_groups?.length ?? 0) > 0 && (
                  <div
                    role="group"
                    aria-label="Ingredient groups"
                    className="layout-switch"
                  >
                    {recipe.document.ingredient_groups!.map((group) => {
                      const count = recipe.document.ingredients.filter(
                        (l) => l.group === group.id,
                      ).length;
                      return (
                        <button
                          key={group.id}
                          type="button"
                          aria-expanded={!collapsed.has(group.id!)}
                          aria-label={`${group.title} (${count})`}
                          onClick={() => toggleGroup(group.id!)}
                        >
                          {group.title} ({count})
                          {collapsed.has(group.id!) ? " · collapsed" : ""}
                        </button>
                      );
                    })}
                  </div>
                )}
                {traceStatus && (
                  <>
                    <p role="status" className="trace-status">
                      {traceStatus.text}
                    </p>
                    <button type="button" onClick={clearTrace}>
                      Clear trace
                    </button>
                  </>
                )}
                {effectiveLayout === "table" ? (
                  <EngineeringTable
                    document={recipe.document}
                    scaled={notes ? current!.engineering_inputs : null}
                    scale={current?.scale}
                    notes={notes}
                    selection={selection}
                    onSelect={setSelection}
                    collapsed={collapsed}
                    onToggleGroup={toggleGroup}
                    quantityControl={quantityControl}
                  />
                ) : (
                  <VerticalStages
                    document={recipe.document}
                    scaled={notes ? current!.engineering_inputs : null}
                    scale={current?.scale}
                    notes={notes}
                    selection={selection}
                    onSelect={setSelection}
                    collapsed={collapsed}
                    onToggleGroup={toggleGroup}
                    quantityControl={quantityControl}
                  />
                )}
              </>
            );
          })()
        : children(planNote)}
    </>
  );
}
