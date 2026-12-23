import { useEffect, useState, type ReactNode } from "react";
import type { Line } from "./api";
import { FLAGS } from "./ComponentLinks";
import type { CheckKind, Part } from "./cookSessionApi";
import { traceIngredient, type Selection } from "./diagram";
import { EngineeringTable, LineTags } from "./EngineeringTable";
import type { MealWarning } from "./mealApi";
import { amountNeeded, type PlanUse } from "./PlanBatches";
import { planNotes } from "./planNotes";
import { readable, readableAdjustment } from "./readableAmount";
import { useNarrowLayout } from "./diagramReading";
import { VerticalStages } from "./VerticalStages";

/** Where the linked portion comes from. Cooking has no method for a use without a recipe. */
function UseLine({ use }: { use: PlanUse }) {
  const amount = (value: string, unit: string) =>
    readable(value, unit) + " " + unit;
  const { supply } = use;
  const from = supply
    ? [
        supply.stored !== "0" &&
          amount(supply.stored, supply.unit) + " from stock",
        supply.bought !== "0" && amount(supply.bought, supply.unit) + " to buy",
        supply.made !== "0" &&
          use.batch_id &&
          amount(supply.made, supply.unit) + " from its batch",
      ].filter(Boolean)
    : [];
  const noMethod = use.flags.includes("unlinked");
  return (
    <li>
      <strong>{use.title ?? use.label}</strong> · {amountNeeded(use)}
      {!!from.length && " · " + from.join(", ")}
      {noMethod ? (
        <p className="cook-flag">
          No recipe is linked, so there is no method for it here.
        </p>
      ) : (
        supply?.unresolved !== "0" &&
        use.flags.map((flag) => (
          <p key={flag} className="cook-flag">
            Not worked out · {FLAGS[flag] ?? flag}
          </p>
        ))
      )}
    </li>
  );
}

/** What the plan could not settle about a line. Uses say so in their own list. */
function concern({ code, text, fragments }: MealWarning): string | null {
  if (code === "unresolved_line")
    return `“${text}” is not read as an ingredient, so its amount is as written.`;
  if (code === "unread_part")
    return `“${fragments?.join("”, “")}” in “${text}” was not read.`;
  if (code === "unverified_substitute")
    return `${text}: check this substitute yourself.`;
  if (code === "pending_scale")
    return `“${text}”: the recipe scales this its own way, and nobody confirmed the amount.`;
  return null;
}

/** One dish or batch as it was pinned, in either format. */
export function CookingPart({
  part,
  warnings,
  tooManyPaths,
  engineering,
  check,
}: {
  part: Part;
  /** What the plan warned about, for the whole cook session. */
  warnings: MealWarning[];
  /** The plan linked too many recipes to work any of them out. */
  tooManyPaths: boolean;
  engineering: boolean;
  /** The check beside one line, which includes the line's own text. */
  check: (kind: CheckKind, line: Line, index: number) => ReactNode;
}) {
  const { plan, batch, uses } = part;
  const { document } = plan;
  const scale = plan.scale ?? "1";
  const graph = document.engineering;
  const [selection, setSelection] = useState<Selection | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const narrow = useNarrowLayout();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setSelection(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const notes = plan.requirements
    ? planNotes(
        { document },
        {
          scale,
          requirements: plan.requirements,
          engineering_inputs: plan.engineering_inputs,
        },
      )
    : undefined;
  const note = (line: Line) =>
    notes?.get(line.id!)?.map((found) => (
      <span key={found.text} className="plan-note">
        {"Plan: " + found.text}
      </span>
    ));
  const concerns = warnings
    .filter(
      (found) =>
        found.dish_id === part.scope.dish_id &&
        found.batch_id === part.scope.batch_id,
    )
    .flatMap((found) => concern(found) ?? []);
  const adjusted = new Map(
    plan.steps?.map((step) => [step.id, step.adjustments ?? []]),
  );
  const traced =
    selection?.kind === "ingredient" && graph
      ? document.ingredients.find((line) => line.id === selection.id)?.text +
        " · " +
        [...traceIngredient(graph, selection.id)]
          .map((id) => graph.actions.find((action) => action.id === id)?.label)
          .join(", ")
      : null;

  /** Clearing removes the button that had focus, so the diagram takes it back. */
  function clearTrace() {
    const controls = [
      ...window.document.querySelectorAll<HTMLElement>(
        "[data-ingredient-control]",
      ),
    ];
    const from = controls.find(
      (control) => control.dataset.ingredientControl === selection?.id,
    );
    setSelection(null);
    (from ?? controls[0])?.focus();
  }

  /** The lines of one field under their group titles, numbered as in the recipe. */
  const lines = (kind: CheckKind) => {
    const all = kind === "step" ? document.steps : document.ingredients;
    const groups =
      (kind === "step"
        ? document.instruction_groups
        : document.ingredient_groups) ?? [];
    const known = new Set(groups.map((group) => group.id));
    const row = (line: Line) => (
      <li key={line.id}>
        {check(kind, line, all.indexOf(line))}
        <LineTags line={line} />
        {kind === "ingredient"
          ? note(line)
          : adjusted.get(line.id)?.map((text) => (
              <span key={text} className="plan-note">
                {"Plan: " + readableAdjustment(text)}
              </span>
            ))}
      </li>
    );
    const loose = all.filter((line) => !line.group || !known.has(line.group));
    return (
      <>
        {groups.map((group) => (
          <div key={group.id}>
            <h5>{group.title}</h5>
            <ul className="cook-lines">
              {all.filter((line) => line.group === group.id).map(row)}
            </ul>
          </div>
        ))}
        {!!loose.length && <ul className="cook-lines">{loose.map(row)}</ul>}
      </>
    );
  };

  const reading = {
    document,
    scaled: plan.engineering_inputs,
    scale,
    changedResults: plan.changed_results,
    notes,
    selection,
    onSelect: setSelection,
    collapsed,
    onToggleGroup: (id: string) =>
      setCollapsed((before) => {
        const next = new Set(before);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
  };
  return (
    <>
      {batch?.problem || !plan.scale ? (
        <p className="cook-flag">
          This batch could not be scaled, so amounts show the recipe as written.
        </p>
      ) : (
        <p>
          Amounts for scale {readable(scale)}×
          {batch?.total &&
            `, making ${readable(batch.total, batch.unit)} ${batch.unit}`}
        </p>
      )}
      {tooManyPaths && (
        <p className="cook-flag">
          This plan links too many recipes, so none of their methods are here.
        </p>
      )}
      {!!concerns.length && (
        <>
          <h4>Check these yourself</h4>
          <ul className="cook-flag">
            {concerns.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        </>
      )}
      {!!uses.length && (
        <>
          <h4>Linked recipes</h4>
          <ul>
            {uses.map((use) => (
              <UseLine key={JSON.stringify(use.path)} use={use} />
            ))}
          </ul>
        </>
      )}
      {engineering && graph?.complete && (
        <>
          {selection && (
            <>
              {traced && <p role="status">Tracing {traced}</p>}
              <button type="button" onClick={clearTrace}>
                Clear trace
              </button>
            </>
          )}
          {narrow ? (
            <VerticalStages {...reading} />
          ) : (
            <EngineeringTable {...reading} />
          )}
        </>
      )}
      <h4>Ingredients to check</h4>
      {document.ingredients.length ? (
        lines("ingredient")
      ) : (
        <p>No ingredient lines.</p>
      )}
      <h4>Steps to check</h4>
      {document.steps.length ? (
        lines("step")
      ) : (
        <p>Incomplete recipe · Steps are missing.</p>
      )}
    </>
  );
}
