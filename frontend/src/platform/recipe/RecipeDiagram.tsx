import { useEffect, useState, type ReactNode } from "react";
import type { Line, Recipe } from "../api";
import type { Selection } from "../diagram";
import { DiagramLayout, LayoutConflict, LayoutNotice } from "../DiagramLayout";
import {
  GroupSwitch,
  LayoutSwitch,
  TraceStatus,
  useDiagramReading,
} from "../diagramReading";
import { DiagramSummary, UnfinishedDiagram } from "../DiagramSummary";
import { EngineeringTable } from "../EngineeringTable";
import { MealView, useMealReading } from "../MealReference";
import { useMode } from "../mode";
import { Button } from "../parts/Button";
import { Chip } from "../parts/Chip";
import { Problem } from "../parts/Section";
import { planChanges, planNotes } from "../planNotes";
import { QuickQuantity } from "../QuickQuantity";
import type { DiagramLayoutState } from "../useDiagramLayout";
import { VerticalStages } from "../VerticalStages";
import { totalOf } from "./lineTotal";
import { lineWords } from "./lineWords";
import { DISH } from "./planView";
import { wellRead } from "./readLine";
import { servingsText } from "./servings";
import { stepSentence, stepsAt } from "./stepsAt";
import { linksRecipes, type AmountsOnPage } from "./useAmounts";

/** What the reader did to the diagram: layout, trace and closed groups. Lost with the page. */
export function useDiagram(recipe: Recipe, active: boolean) {
  const own = useDiagramReading(active);
  // The linked view has more lines, so it keeps its own trace.
  const linked = useMealReading(active);
  const [adjusting, setAdjusting] = useState(false);
  const [withLinks, setWithLinks] = useState(true);
  /** Whether “…” is open. Until someone presses it, it is only in dev mode. */
  const [options, setOptions] = useState<boolean | null>(null);
  useEffect(() => {
    own.reset();
    linked.reset();
  }, [recipe.revision_id]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    ...{ own, linked, adjusting, setAdjusting, withLinks, setWithLinks },
    ...{ options, setOptions },
  };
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
  making,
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
  /** Offers to make a diagram, or says how that goes. Null where nobody can. It is empty beside a diagram that nothing is wrong with. */
  making: ReactNode;
  /** Opens the editor at the diagram. Absent for an archived recipe. */
  onRepair?: () => void;
  onRefresh: () => void;
}) {
  const { dev } = useMode();
  const { document } = recipe;
  const graph = document.engineering;
  if (!graph)
    return (
      <div className="grid gap-4">
        <p className="text-quiet">This recipe has no diagram yet.</p>
        {making}
      </div>
    );
  const { plan } = shown;
  const notes = plan ? planNotes(recipe, plan) : undefined;
  const at = stepsAt(document, shown);
  const stepText = (step: Line) => stepSentence(at(step));
  const summary = (
    <DiagramSummary {...{ recipe, dev, plan, notes, stepText }} />
  );
  if (!graph.complete)
    return (
      <div className="grid gap-4">
        {!graph.actions.length && making}
        <div data-old>
          <UnfinishedDiagram dev={dev} onRepair={onRepair} />
          {summary}
        </div>
        {/* Below what is there, so that it moves nothing. */}
        {!!graph.actions.length && making}
      </div>
    );

  const { own, adjusting, setAdjusting } = state;
  const open = state.options ?? dev;
  const changes = plan ? planChanges(plan) : undefined;
  const props = {
    document,
    tools: open,
    /** The words of the list on the Recipe tab. */
    lineAt: (line: Line) => {
      const { parts, added } = lineWords(
        line,
        plan?.requirements?.filter((r) => r.ingredient_id === line.id) ?? null,
        shown.scale,
        plan ? totalOf(document, plan, line) : undefined,
      );
      const servings = servingsText(shown.scale, document.servings ?? null);
      return {
        parts,
        added: added.length ? [`For ${servings}: ${added.join(", ")}`] : [],
        notes: (changes?.get(line.id!) ?? []).map(({ text }) => text),
      };
    },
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
    stepText,
  };
  const ownDiagram = (
    <>
      {open && (
        <LayoutSwitch reading={own}>
          {!kitchen && (
            <Button
              aria-expanded={adjusting}
              onClick={() => setAdjusting((before) => !before)}
            >
              Adjust layout
            </Button>
          )}
        </LayoutSwitch>
      )}
      <LayoutNotice layout={arrangement} />
      {open && adjusting && !kitchen ? (
        <DiagramLayout
          document={document}
          layout={arrangement}
          onRecipeRefresh={onRefresh}
        />
      ) : (
        // A save can meet someone else's after its controls are put away.
        !kitchen && (
          <LayoutConflict layout={arrangement} onRecipeRefresh={onRefresh} />
        )
      )}
      {open && <GroupSwitch document={document} reading={own} />}
      <TraceStatus document={document} reading={own} />
      {own.layout === "table" ? (
        <EngineeringTable {...props} widths={arrangement.stageWidths} />
      ) : (
        <VerticalStages {...props} />
      )}
    </>
  );
  return (
    <div className="grid gap-4">
      <Button
        icon
        look="bare"
        aria-label="Diagram options"
        aria-expanded={open}
        onClick={() => state.setOptions(!open)}
        className="justify-self-end"
      >
        …
      </Button>
      {linksRecipes(recipe) ? (
        <WithLinks
          recipe={recipe}
          state={state}
          options={open}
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
      {open && <div data-old>{summary}</div>}
      {making}
    </div>
  );
}

/** The recipe with the recipes it links to, or its own diagram when those cannot be drawn. */
function WithLinks({
  recipe,
  state: { withLinks, setWithLinks, linked: reading },
  options,
  linked,
  error,
  loading,
  onRetry,
  children,
}: {
  recipe: Recipe;
  state: ReturnType<typeof useDiagram>;
  /** Whether the diagram's “…” is open. */
  options: boolean;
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
      {options && (
        <div>
          <Chip chosen={withLinks} onClick={() => setWithLinks((on) => !on)}>
            Show linked recipes
          </Chip>
        </div>
      )}
      {!withLinks ? (
        children
      ) : linked ? (
        <MealView
          plan={linked}
          names={{ [DISH]: recipe.document.title }}
          reading={reading}
          serve={false}
          tools={options}
          format="engineering"
        />
      ) : loading || !error ? (
        // The linked recipes are far taller, but this softens the jump.
        <p role="status" className="min-h-80">
          Working out the linked recipes…
        </p>
      ) : (
        <>
          <Problem>{error}</Problem>
          <div>
            <Button onClick={onRetry}>Try again</Button>
          </div>
          {children}
        </>
      )}
    </>
  );
}
