import { useEffect, useRef, useState, type ReactNode } from "react";
import { type Line, type Recipe } from "./api";
import { EngineeringTable, type ScaledInput } from "./EngineeringTable";
import { useMode } from "./mode";
import { planNotes } from "./planNotes";
import { RecipePrint } from "./RecipePrintSheet";
import {
  FORMAT_LABEL as LABEL,
  type RecipeFormatName as Format,
} from "./RecipeProse";
import { VerticalStages } from "./VerticalStages";
import { QuickQuantity } from "./QuickQuantity";
import { DiagramLayout, LayoutNotice } from "./DiagramLayout";
import { useDiagramLayout } from "./useDiagramLayout";
import type { Selection } from "./diagram";
import {
  GroupSwitch,
  LayoutSwitch,
  TraceStatus,
  useDiagramReading,
} from "./diagramReading";
import { LinkedReference } from "./LinkedReference";
import { useMealReading } from "./MealReference";
import type {
  ComponentChoice,
  PlanBatch,
  PlanSelection,
  PlanUse,
} from "./PlanBatches";
import { usePanelRequest, whyRefused } from "./usePanelRequest";
import "./RecipeFormat.css";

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
  /** The outputs of actions whose amounts nobody can tell in this plan. */
  changed_results?: string[];
  /** Null when nobody can tell what the plan makes of the recipe's yields. */
  yield_scale?: string | null;
  engineering_inputs?: ScaledInput[];
  /** Every choice of the plan, for a view that works its linked recipes out again. */
  selections?: Record<string, PlanSelection>;
  component_choices?: ComponentChoice[];
  /** What the plan needs of every linked recipe, by its path of links. */
  uses?: PlanUse[];
  batches?: PlanBatch[];
  requirements?: Array<{
    id?: string;
    optional?: boolean;
    ingredient_id: string;
    food: string;
    display: string;
    details?: string[];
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

const PLAN_FAILED = "Your cooking plan could not load.";

const viewPath = (recipeId: string) =>
  "/preferences/recipe-view?recipe_id=" + encodeURIComponent(recipeId);

/**
 * Chooses the recipe presentation. Switching is temporary; only the save buttons
 * write a preference. The cooking plan is read, never changed.
 */
export function RecipeFormat({
  recipe,
  plan,
  onPlanShown,
  onRepair,
  onRecipeRefresh,
  kitchen,
  opening = false,
  children,
}: {
  recipe: Recipe;
  /** The open cooking plan's current choices, saved or previewed. */
  plan?: CookPlanView | null;
  /** Told which plan these amounts follow, for what the page shows beside them. */
  onPlanShown?: (plan: CookPlanView | null) => void;
  onRepair?: () => void;
  onRecipeRefresh?: () => void;
  /** Kitchen view shows the saved layout without its controls. */
  kitchen?: boolean;
  /** The page is still loading, so the recipe reads as prose until the diagram is complete. */
  opening?: boolean;
  children: (planNote: (lineId: string) => ReactNode) => ReactNode;
}) {
  const graph = recipe.document.engineering;
  const { dev } = useMode();
  const [view, setView] = useState<ViewPreference | null>(null);
  const [temporary, setTemporary] = useState<Format | null>(null);
  const shown = temporary ?? view?.effective ?? "traditional";
  // Both reset per recipe. The linked view has more lines, so it keeps its own trace.
  const reading = useDiagramReading(shown === "engineering");
  const linkedReading = useMealReading(shown === "engineering");
  const arrangement = useDiagramLayout(recipe);
  const [adjusting, setAdjusting] = useState(false);
  useEffect(() => {
    reading.reset();
    linkedReading.reset();
  }, [recipe.revision_id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [savedPlan, setSavedPlan] = useState<CookPlanView | null>(null);
  const [message, setMessage] = useState("");
  const [planFailed, setPlanFailed] = useState(false);
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // Each write keeps its own key, so a retry can be offered as a button.
  const { read, write: put } = usePanelRequest();
  // Bumped when the recipe changes; responses from an older generation are dropped.
  const generation = useRef(0);

  // A response counts only for the recipe that asked for it.
  const guard = () => {
    const mine = generation.current;
    return () => mine === generation.current;
  };

  function loadView() {
    const live = guard();
    setLoadFailed(false);
    return read<ViewPreference>(viewPath(recipe.id)).then(
      (v) => {
        if (v && live()) setView(v);
      },
      () => {
        if (live()) setLoadFailed(true);
      },
    );
  }

  useEffect(() => {
    generation.current++;
    setView(null);
    setTemporary(null);
    reading.setLayoutChoice("auto");
    linkedReading.setLayoutChoice("auto");
    setAdjusting(false);
    reading.reset();
    linkedReading.reset();
    setMessage("");
    setPending(null);
    setBusy(false);
    void loadView();
    // loadView reads only the recipe id, and resetting the reading needs nothing else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.id]);

  useEffect(() => {
    setSavedPlan(null);
    setPlanFailed(false);
    let current = true;
    read<CookPlanView>(
      "/recipes/" + encodeURIComponent(recipe.id) + "/cooking-plan",
    ).then(
      (p) => {
        if (current) setSavedPlan(p);
      },
      () => {
        if (!current) return;
        setPlanFailed(true);
        if (graph) setMessage(PLAN_FAILED);
      },
    );
    return () => {
      current = false;
    };
  }, [recipe.id, recipe.revision_id, !!graph]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = plan ?? savedPlan;
  useEffect(() => onPlanShown?.(current), [current]); // eslint-disable-line react-hooks/exhaustive-deps
  const print = (
    <RecipePrint
      key={recipe.id}
      recipe={recipe}
      plan={current}
      planFailed={planFailed}
      shown={shown}
      rowOrder={arrangement.rows}
    />
  );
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

  if (!graph)
    return (
      <>
        {planFailed && !current && <p role="status">{PLAN_FAILED}</p>}
        {stale}
        {print}
        {children(planNote)}
      </>
    );

  if (!graph.complete) {
    return (
      <>
        <p role="status">
          {dev
            ? "Draft graph: traditional prose is shown. "
            : "The diagram of this recipe is not finished, so the recipe shows as text. "}
          {!dev ? (
            "It can be repaired in dev mode, which you turn on in Settings."
          ) : onRepair ? (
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
            "Unarchive the recipe to repair its links."
          )}
        </p>
        {message && <p role="status">{message}</p>}
        {stale}
        {print}
        {children(planNote)}
      </>
    );
  }

  async function save(body: Record<string, unknown>, operation_id: string) {
    const live = guard();
    setBusy(true);
    setMessage("");
    try {
      const next = await put<ViewPreference>(
        "/preferences/recipe-view",
        "PATCH",
        { ...body, operation_id },
      );
      if (!next || !live()) return;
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
      if (whyRefused(e)?.stale) {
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

  const linksRecipes = recipe.document.components?.some((c) => c.recipe_id);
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
            onRefresh={onRecipeRefresh}
          />
        ) : null
    : undefined;
  /** This recipe's own graph, in the reader's saved arrangement. */
  const ownDiagram = () => {
    const props = {
      document: recipe.document,
      scaled: notes ? current!.engineering_inputs : null,
      scale: current?.scale,
      changedResults: current?.changed_results,
      notes,
      selection: reading.selection,
      onSelect: (next: Selection | null) => reading.select(next),
      collapsed: reading.collapsed,
      onToggleGroup: reading.toggleGroup,
      quantityControl,
      rowOrder: arrangement.rows,
    };
    return (
      <>
        <LayoutSwitch reading={reading}>
          {!kitchen && (
            <button
              type="button"
              aria-expanded={adjusting}
              onClick={() => setAdjusting((open) => !open)}
            >
              Adjust layout
            </button>
          )}
        </LayoutSwitch>
        <LayoutNotice layout={arrangement} />
        {adjusting && !kitchen && (
          <DiagramLayout
            document={recipe.document}
            layout={arrangement}
            onRecipeRefresh={onRecipeRefresh}
          />
        )}
        <GroupSwitch document={recipe.document} reading={reading} />
        <TraceStatus document={recipe.document} reading={reading} />
        {reading.layout === "table" ? (
          <EngineeringTable {...props} widths={arrangement.stageWidths} />
        ) : (
          <VerticalStages {...props} />
        )}
      </>
    );
  };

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
      {print}
      {(shown !== "engineering" || opening) && children(planNote)}
      {shown === "engineering" && (
        <div hidden={opening}>
          {linksRecipes ? (
            <LinkedReference
              key={"linked:" + recipe.id}
              recipe={recipe}
              plan={applies ? current : null}
              waiting={!current && !planFailed}
              reading={linkedReading}
            >
              {ownDiagram()}
            </LinkedReference>
          ) : (
            ownDiagram()
          )}
        </div>
      )}
    </>
  );
}
