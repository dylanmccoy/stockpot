import { useEffect, useMemo, useState } from "react";
import type { Selection } from "./diagram";
import {
  GroupSwitch,
  LayoutSwitch,
  TraceStatus,
  useDiagramReading,
} from "./diagramReading";
import { EngineeringTable } from "./EngineeringTable";
import type { MealPreview, Totals } from "./mealApi";
import {
  combineMeal,
  groupsReached,
  type CombinedMeal,
  type Part,
} from "./mealGraph";
import { useMode } from "./mode";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Chip, Chips } from "./parts/Chip";
import { Problem } from "./parts/Section";
import { MealPrint } from "./MealPrintSheet";
import { Amounts, PartProse, remarksOf } from "./MealProse";
import { shareText } from "./MealTotals";
import { FORMAT_LABEL, type RecipeFormatName } from "./RecipeProse";
import { stockWords, type StockWords } from "./stockWords";
import { usePanelRequest } from "./usePanelRequest";
import { VerticalStages } from "./VerticalStages";

/** How a reader looks at a combined diagram. Pass whether it is on screen. */
export function useMealReading(active: boolean) {
  const diagram = useDiagramReading(active);
  // Until the reader says otherwise, several groups open apart.
  const [grouped, setGrouped] = useState(true);
  const [availability, setAvailability] = useState(false);
  return {
    ...diagram,
    grouped,
    setGrouped,
    availability,
    setAvailability,
    reset() {
      diagram.reset();
      setGrouped(true);
      setAvailability(false);
    },
  };
}
export type MealReading = ReturnType<typeof useMealReading>;

/** The format to read in: what the reader picked for now, otherwise their default. */
function useFormat() {
  const { read } = usePanelRequest();
  const [picked, pick] = useState<RecipeFormatName | null>(null);
  const [usual, setUsual] = useState<RecipeFormatName>("traditional");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    read<{ format: RecipeFormatName }>("/preferences/recipe-view").then(
      (view) => view && setUsual(view.format),
      () => setFailed(true),
    );
  }, [read]);
  return { format: picked ?? usual, pick, failed: failed && !picked };
}

/**
 * The dinner to read or print: every dish with its handoffs, and its stock once asked for. It
 * shows one reply for the plan on screen, and nothing while that is on its way. Read only.
 */
export function MealReference({
  title,
  unsaved,
  result,
  names,
  problems,
  error,
  onRetry,
}: {
  /** What to call the dinner on paper. */
  title: string;
  /** What the plan on screen has that the saved meal lacks, in words, or nothing. */
  unsaved: string;
  /** The reply for the plan on screen, or null without one. */
  result: MealPreview | null;
  /** Each dish as the editor calls it, by its ID. */
  names: Record<string, string>;
  /** What to repair first, when the meal is not ready. */
  problems: string[];
  error: string;
  onRetry: () => void;
}) {
  const { format, pick, failed } = useFormat();
  // Escape clears a trace only where the reader can see it.
  const reading = useMealReading(format === "engineering");
  const plan = (!error && result?.plan) || null;
  const { dev } = useMode();
  /** Whether “…” of the diagram is open. Until someone presses it, it is only in dev mode. */
  const [options, setOptions] = useState<boolean | null>(null);
  const open = options ?? dev;
  return (
    <section data-ui aria-label="Meal to read" className="grid gap-4">
      <h2 className="text-xl font-bold">Meal to read</h2>
      <Chips label="Meal format">
        {(["traditional", "engineering"] as const).map((name) => (
          <Chip key={name} chosen={format === name} onClick={() => pick(name)}>
            {FORMAT_LABEL[name]}
          </Chip>
        ))}
      </Chips>
      {failed && (
        <p role="status">
          Your default format could not load, so this opens in Traditional.
        </p>
      )}
      <MealPrint
        title={title}
        unsaved={unsaved}
        plan={plan}
        blocked={
          error
            ? "Nothing to print, because the meal could not be worked out."
            : result
              ? "Nothing to print until the meal is ready."
              : "Nothing to print until the meal is worked out."
        }
        names={names}
        shown={format}
      />
      {error ? (
        <>
          <Problem>The meal could not be worked out. {error}</Problem>
          <div>
            <Button onClick={onRetry}>Try again</Button>
          </div>
        </>
      ) : !result ? (
        <p role="status">Working out the meal…</p>
      ) : !plan ? (
        <p role="status">
          Nothing is shown until the meal is ready: {problems.join("; ")}.
        </p>
      ) : (
        <>
          {format === "engineering" && (
            <Button
              icon
              look="bare"
              aria-label="Diagram options"
              aria-expanded={open}
              onClick={() => setOptions(!open)}
              className="justify-self-end"
            >
              …
            </Button>
          )}
          <MealView
            plan={plan}
            names={names}
            reading={reading}
            serve
            format={format}
            tools={open || format === "traditional"}
          />
        </>
      )}
    </section>
  );
}

export function MealView({
  plan,
  names,
  reading,
  serve,
  format,
  tools = true,
}: {
  plan: Totals;
  names: Record<string, string>;
  reading: MealReading;
  /** Whether the dishes end at one serving point. A recipe read alone just ends. */
  serve: boolean;
  format: RecipeFormatName;
  /** Whether the controls of the diagram show. */
  tools?: boolean;
}) {
  const meal = useMemo(
    () =>
      combineMeal(plan, names, {
        by: plan.dishes.length > 1 ? "dish" : "component",
        serve,
      }),
    [plan, JSON.stringify(names), serve], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const stock = reading.availability ? stockWords(plan, meal.parts) : null;
  const groups = meal.document.ingredient_groups!;
  const grouped = reading.grouped && groups.length > 1;
  const document = grouped
    ? meal.document
    : { ...meal.document, ingredient_groups: [] };
  const known = (id: string) =>
    meal.scope.owners.has(id) || meal.scope.scales.has(id);
  // A dish that left the meal takes its trace with it.
  const selection =
    reading.selection && known(reading.selection.id) ? reading.selection : null;
  const props = {
    document,
    tools,
    scaled: meal.scaled,
    notes: meal.notes,
    scope: {
      ...meal.scope,
      remarks: remarksOf(meal.portions, !!stock),
      stock: stock?.lines,
    },
    selection,
    onSelect: (next: Selection | null) =>
      reading.select(next, next ? groupsReached(meal, next) : []),
    collapsed: grouped ? reading.collapsed : new Set<string>(),
    onToggleGroup: reading.toggleGroup,
  };
  const traditional = format === "traditional";
  const drawn = !traditional && meal.parts.some((part) => part.drawn);
  const Diagram =
    reading.layout === "table" ? EngineeringTable : VerticalStages;
  return (
    <>
      {plan.expansion.problem && (
        <Card tone="notice" className="p-3">
          Too many recipes are linked here, or linked too deeply, so no linked
          recipe is {traditional ? "shown" : "drawn"}.
        </Card>
      )}
      <Amounts parts={meal.parts} />
      {drawn && tools && <LayoutSwitch reading={reading} />}
      {tools && (
        <div
          data-ui
          role="group"
          aria-label="View"
          className="flex flex-wrap gap-2"
        >
          {drawn && groups.length > 1 && (
            <Chip chosen={grouped} onClick={() => reading.setGrouped(!grouped)}>
              {plan.dishes.length > 1 ? "Group dishes" : "Group linked recipes"}
            </Chip>
          )}
          <Chip
            chosen={reading.availability}
            onClick={() => reading.setAvailability(!reading.availability)}
          >
            Show availability
          </Chip>
        </div>
      )}
      {stock && <Availability stock={stock} meal={meal} />}
      {drawn && (
        <>
          {tools && (
            <GroupSwitch
              document={document}
              reading={reading}
              label={plan.dishes.length > 1 ? "Dishes" : "Linked recipes"}
            />
          )}
          <TraceStatus
            document={document}
            reading={{ selection, clearTrace: reading.clearTrace }}
            owners={meal.scope.owners}
          />
          <Diagram {...props} />
        </>
      )}
      {meal.parts
        .filter((part) => traditional || !part.drawn)
        .map((part) => (
          <WrittenRecipe
            key={part.key}
            part={part}
            stock={stock}
            traditional={traditional}
          />
        ))}
    </>
  );
}

function Availability({
  stock,
  meal,
}: {
  stock: StockWords;
  meal: CombinedMeal;
}) {
  const ownerOf = (dish_id: string, batch_id: string | null) =>
    meal.parts.find(
      ({ dish, batch }) =>
        dish.dish_id === dish_id && (batch?.batch_id ?? null) === batch_id,
    )?.owner;
  return (
    <Card role="region" aria-label="Availability" className="grid gap-2 p-4">
      <h3 className="text-lg font-bold">Availability</h3>
      {stock.overall.map((text) => (
        <p key={text}>{text}</p>
      ))}
      <p>Planned only. Nothing is reserved or taken from stock.</p>
      <ul className="grid gap-2">
        {stock.shortfalls.map(({ need, text }, i) => (
          <li key={i}>
            <strong className="font-bold">{need.food}</strong> · {text}
            <ul className="text-sm text-quiet">
              {need.contributions.map((share, n) => (
                <li key={n}>
                  {ownerOf(share.dish_id, share.batch_id)} · {shareText(share)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const PROSE =
  "[&_:is(h4,h5)]:pt-2 [&_:is(h4,h5)]:font-bold [&_ol]:list-decimal [&_ul]:list-disc [&_:is(ol,ul)]:pl-6 [&_li]:py-0.5 [&_.optional-tag]:text-quiet";

/** One dish or batch that is not in the diagram. */
function WrittenRecipe({
  part,
  stock,
  traditional,
}: {
  part: Part;
  stock: StockWords | null;
  /** The reader asked for prose, so nothing needs to explain it. */
  traditional: boolean;
}) {
  return (
    <Card
      role="article"
      aria-label={"Written recipe: " + part.owner}
      className={"grid gap-1 p-4 " + PROSE}
    >
      <h3 className="text-lg font-bold">{part.owner}</h3>
      {!traditional && !part.problem && (
        <p>
          This recipe has no complete diagram, so its instructions are shown in
          full.
        </p>
      )}
      <PartProse part={part} stock={stock} level={4} />
    </Card>
  );
}
