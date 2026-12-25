import { useEffect, useState, type ReactNode } from "react";
import type { Recipe } from "../api";
import type { Selection } from "../diagram";
import { DiagramLayout, LayoutNotice } from "../DiagramLayout";
import {
  GroupSwitch,
  LayoutSwitch,
  TraceStatus,
  useDiagramReading,
} from "../diagramReading";
import { EngineeringSummary } from "../EngineeringEditor";
import { EngineeringTable } from "../EngineeringTable";
import { MealView, useMealReading } from "../MealReference";
import { useMode } from "../mode";
import { inputNote, planNotes } from "../planNotes";
import { QuickQuantity } from "../QuickQuantity";
import type { DiagramLayoutState } from "../useDiagramLayout";
import { VerticalStages } from "../VerticalStages";
import { DISH } from "./planView";
import { linksRecipes, type AmountsOnPage } from "./useAmounts";
import "../RecipeDiagram.css";

/** What the reader did to the diagram: layout, trace and closed groups. Lost with the page. */
export function useDiagram(recipe: Recipe, active: boolean) {
  const own = useDiagramReading(active);
  // The linked view has more lines, so it keeps its own trace.
  const linked = useMealReading(active);
  const [adjusting, setAdjusting] = useState(false);
  const [withLinks, setWithLinks] = useState(true);
  useEffect(() => {
    own.reset();
    linked.reset();
  }, [recipe.revision_id]); // eslint-disable-line react-hooks/exhaustive-deps
  return { own, linked, adjusting, setAdjusting, withLinks, setWithLinks };
}

/**
 * The diagram of a recipe for the servings on the page, with everything that is only about it.
 * `state` comes from `useDiagram`, so it outlives this tab. Without a finished diagram it says why
 * there is none.
 */
export function RecipeDiagram({
  recipe,
  state,
  arrangement,
  amounts: { shown, loading, retry },
  kitchen,
  onRepair,
  onRefresh,
}: {
  recipe: Recipe;
  state: ReturnType<typeof useDiagram>;
  /** The reader's saved order of rows and width of stages. */
  arrangement: DiagramLayoutState;
  amounts: Pick<AmountsOnPage, "shown" | "loading" | "retry">;
  /** Kitchen view shows the saved arrangement without its controls. */
  kitchen: boolean;
  /** Opens the editor at the diagram. Absent for an archived recipe. */
  onRepair?: () => void;
  onRefresh: () => void;
}) {
  const { dev } = useMode();
  const { document } = recipe;
  const graph = document.engineering;
  if (!graph)
    return <p className="text-quiet">This recipe has no diagram yet.</p>;
  const { plan } = shown;
  const notes = plan ? planNotes(recipe, plan) : undefined;
  const summary = (
    <EngineeringSummary
      document={document}
      planNote={(action, position) => {
        const note =
          plan && notes && inputNote(document, plan, notes, action, position);
        return note && <span className="plan-note">{"Plan: " + note}</span>;
      }}
    />
  );
  if (!graph.complete)
    return (
      <div data-old>
        <p role="status">
          {dev
            ? "Draft graph: traditional prose is shown. "
            : "The diagram of this recipe is not finished, so the recipe shows as text. "}
          {!dev ? (
            "It can be repaired in dev mode, which is in Settings."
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
        {summary}
      </div>
    );

  const { own, adjusting, setAdjusting } = state;
  const props = {
    document,
    scaled: notes ? plan!.engineering_inputs : null,
    scale: plan?.scale,
    changedResults: plan?.changed_results,
    notes,
    selection: own.selection,
    onSelect: (next: Selection | null) => own.select(next),
    collapsed: own.collapsed,
    onToggleGroup: own.toggleGroup,
    quantityControl: (line: Recipe["document"]["ingredients"][0], i: number) =>
      wellRead(line) ? (
        <QuickQuantity
          key={recipe.revision_id + ":" + line.id}
          line={line}
          index={i}
          recipe={recipe}
          onRefresh={onRefresh}
        />
      ) : null,
    rowOrder: arrangement.rows,
  };
  const ownDiagram = (
    <>
      <LayoutSwitch reading={own}>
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
          document={document}
          layout={arrangement}
          onRecipeRefresh={onRefresh}
        />
      )}
      <GroupSwitch document={document} reading={own} />
      <TraceStatus document={document} reading={own} />
      {own.layout === "table" ? (
        <EngineeringTable {...props} widths={arrangement.stageWidths} />
      ) : (
        <VerticalStages {...props} />
      )}
    </>
  );
  return (
    <div data-old>
      {linksRecipes(recipe) ? (
        <WithLinks
          recipe={recipe}
          state={state}
          linked={shown.linked}
          error={shown.linkedError}
          loading={loading}
          onRetry={retry}
        >
          {ownDiagram}
        </WithLinks>
      ) : (
        ownDiagram
      )}
      {summary}
    </div>
  );
}

/** Whether the server read a line and it has not changed since. */
export const wellRead = ({
  unresolved,
  interpretation,
  text,
}: Recipe["document"]["ingredients"][0]) =>
  !unresolved &&
  !!interpretation?.requirements.length &&
  !interpretation.needs_review &&
  (!interpretation.source_text || interpretation.source_text === text);

/** The recipe with the recipes it links to, or its own diagram when those cannot be drawn. */
function WithLinks({
  recipe,
  state: { withLinks, setWithLinks, linked: reading },
  linked,
  error,
  loading,
  onRetry,
  children,
}: {
  recipe: Recipe;
  state: ReturnType<typeof useDiagram>;
  linked: AmountsOnPage["shown"]["linked"];
  error: string;
  loading: boolean;
  onRetry: () => void;
  /** This recipe's own diagram. */
  children: ReactNode;
}) {
  if (recipe.archived)
    return (
      <>
        <p>
          Only this recipe’s own steps are drawn. Unarchive it to draw its
          linked recipes too.
        </p>
        {children}
      </>
    );
  return (
    <>
      <div className="layout-switch">
        <button
          type="button"
          aria-pressed={withLinks}
          onClick={() => setWithLinks((on) => !on)}
        >
          Show linked recipes
        </button>
      </div>
      {!withLinks ? (
        children
      ) : linked ? (
        <MealView
          plan={linked}
          names={{ [DISH]: recipe.document.title }}
          reading={reading}
          serve={false}
          format="engineering"
        />
      ) : loading || !error ? (
        <p role="status" className="linked-waiting">
          Working out the linked recipes…
        </p>
      ) : (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={onRetry}>
            Try again
          </button>
          {children}
        </>
      )}
    </>
  );
}
