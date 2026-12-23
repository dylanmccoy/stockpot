import { useMemo, useState, type ReactNode } from "react";
import type { Group, Line } from "./api";
import type { Selection } from "./diagram";
import {
  GroupSwitch,
  LayoutSwitch,
  TraceStatus,
  useDiagramReading,
} from "./diagramReading";
import { EngineeringTable, LineTags } from "./EngineeringTable";
import type { MealPreview, Totals } from "./mealApi";
import {
  amount,
  combineMeal,
  groupsReached,
  idIn,
  type CombinedMeal,
  type Part,
  type Portion,
} from "./mealGraph";
import { range, uncovered } from "./MealTotals";
import { typedAmount } from "./readableAmount";
import { stockWords, type StockWords } from "./stockWords";
import { VerticalStages } from "./VerticalStages";
import "./MealReference.css";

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

/**
 * The dinner to read: every dish with its handoffs, and its stock once asked for. It draws
 * one reply for the plan on screen, and nothing while that is on its way. Read only.
 */
export function MealReference({
  result,
  names,
  problems,
  error,
  onRetry,
}: {
  /** The reply for the plan on screen, or null without one. */
  result: MealPreview | null;
  /** Each dish as the editor calls it, by its ID. */
  names: Record<string, string>;
  /** What to repair first, when the meal is not ready. */
  problems: string[];
  error: string;
  onRetry: () => void;
}) {
  const reading = useMealReading(true);
  return (
    <section aria-label="Meal to read" className="meal-reference">
      <h3>Meal to read</h3>
      {error ? (
        <>
          <p role="alert">The meal could not be worked out. {error}</p>
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        </>
      ) : !result ? (
        <p role="status">Working out the meal…</p>
      ) : !result.plan ? (
        <p role="status">
          Nothing is drawn until the meal is ready: {problems.join("; ")}.
        </p>
      ) : (
        <MealDiagram plan={result.plan} names={names} reading={reading} serve />
      )}
    </section>
  );
}

export function MealDiagram({
  plan,
  names,
  reading,
  serve,
}: {
  plan: Totals;
  names: Record<string, string>;
  reading: MealReading;
  /** Whether the dishes end at one serving point. A recipe read alone just ends. */
  serve: boolean;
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
    scaled: meal.scaled,
    notes: meal.notes,
    scope: {
      ...meal.scope,
      remarks: new Map(
        [...meal.portions].map(([id, told]) => [
          id,
          told.map((portion) => portionText(portion, !!stock)),
        ]),
      ),
      stock: stock?.lines,
    },
    selection,
    onSelect: (next: Selection | null) =>
      reading.select(next, next ? groupsReached(meal, next) : []),
    collapsed: grouped ? reading.collapsed : new Set<string>(),
    onToggleGroup: reading.toggleGroup,
  };
  const drawn = meal.parts.some((part) => part.drawn);
  const Diagram =
    reading.layout === "table" ? EngineeringTable : VerticalStages;
  return (
    <>
      {plan.expansion.problem && (
        <p className="meal-flag">
          Too many recipes are linked here, or linked too deeply, so no linked
          recipe is drawn.
        </p>
      )}
      <Amounts meal={meal} />
      {drawn && <LayoutSwitch reading={reading} />}
      <div role="group" aria-label="View" className="layout-switch">
        {drawn && groups.length > 1 && (
          <button
            type="button"
            aria-pressed={grouped}
            onClick={() => reading.setGrouped(!grouped)}
          >
            {plan.dishes.length > 1 ? "Group dishes" : "Group linked recipes"}
          </button>
        )}
        <button
          type="button"
          aria-pressed={reading.availability}
          onClick={() => reading.setAvailability(!reading.availability)}
        >
          Show availability
        </button>
      </div>
      {stock && <Availability stock={stock} meal={meal} />}
      {drawn && (
        <>
          <GroupSwitch
            document={document}
            reading={reading}
            label={plan.dishes.length > 1 ? "Dishes" : "Linked recipes"}
          />
          <TraceStatus
            document={document}
            reading={{ selection, clearTrace: reading.clearTrace }}
            owners={meal.scope.owners}
          />
          <Diagram {...props} />
        </>
      )}
      {meal.parts
        .filter((part) => !part.drawn)
        .map((part) => (
          <WrittenRecipe key={part.key} part={part} stock={stock} />
        ))}
    </>
  );
}

const portionText = (portion: Portion, stock: boolean) =>
  portion.text + (stock && portion.bought ? " · Short" : "");

/** How much of each recipe the plan makes. */
function Amounts({ meal }: { meal: CombinedMeal }) {
  return (
    <ul aria-label="Planned amounts">
      {meal.parts.map(({ key, owner, dish, batch }) => (
        <li key={key}>
          {owner} ·{" "}
          {!batch
            ? typedAmount(dish.scale) + "×"
            : batch.total && !batch.problem
              ? "makes " + amount(batch.total, batch.unit)
              : "amount not worked out"}
        </li>
      ))}
    </ul>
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
    <section aria-label="Availability" className="meal-availability">
      <h4>Availability</h4>
      {stock.overall.map((text) => (
        <p key={text}>{text}</p>
      ))}
      <p>Planned only. Nothing is reserved or taken from stock.</p>
      <ul>
        {stock.shortfalls.map(({ need, text }, i) => (
          <li key={i}>
            <strong>{need.food}</strong> · {text}
            <ul>
              {need.contributions.map((share, n) => (
                <li key={n}>
                  {ownerOf(share.dish_id, share.batch_id)} ·{" "}
                  {share.needed
                    ? range(share.needed, need.unit)
                    : share.original}
                  {uncovered(share, need.unit)}
                  {share.optional && " · Optional"}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A recipe without a complete graph, as its author wrote it, with what the plan changes. */
function WrittenRecipe({
  part,
  stock,
}: {
  part: Part;
  stock: StockWords | null;
}) {
  const { document, notes, owner, problem, uses } = part;
  const ingredient = (line: Line) => (
    <>
      {line.text}
      <LineTags line={line} />
      {line.id &&
        notes.get(line.id)?.map((note) => (
          <span key={note.text} className="plan-note">
            {"Plan: " + note.text}
          </span>
        ))}
      {line.id &&
        stock?.lines.get(idIn(part.key, line.id))?.map((text, i) => (
          <span key={i} className="reading-stock">
            {text}
          </span>
        ))}
    </>
  );
  return (
    <article className="written-recipe" aria-label={"Written recipe: " + owner}>
      <h4>{owner}</h4>
      <p>
        {problem
          ? `Not worked out. ${problem} Amounts are as the recipe writes them, not what to use here.`
          : "This recipe has no complete diagram, so its instructions are shown in full."}
      </p>
      {uses.map((portion, i) => (
        <p key={i} className="reading-remark">
          {portionText(portion, !!stock)}
        </p>
      ))}
      <h5>Ingredients</h5>
      <Grouped
        lines={document.ingredients}
        groups={document.ingredient_groups}
        show={ingredient}
      />
      <h5>Steps</h5>
      <Grouped
        lines={document.steps}
        groups={document.instruction_groups}
        show={(step) => step.text + (step.optional ? " (optional)" : "")}
        ordered
      />
    </article>
  );
}

function Grouped({
  lines,
  groups = [],
  show,
  ordered,
}: {
  lines: Line[];
  groups?: Group[];
  show: (line: Line) => ReactNode;
  ordered?: boolean;
}) {
  if (!lines.length) return <p>None written.</p>;
  const List = ordered ? "ol" : "ul";
  const list = (some: Line[]) =>
    !!some.length && (
      <List>
        {some.map((line, i) => (
          <li key={line.id ?? i}>{show(line)}</li>
        ))}
      </List>
    );
  return (
    <>
      {groups.map((group) => (
        <div key={group.id}>
          <h6>{group.title}</h6>
          {list(lines.filter((line) => line.group === group.id))}
        </div>
      ))}
      {list(
        lines.filter(
          (line) => !groups.some((group) => group.id === line.group),
        ),
      )}
    </>
  );
}
