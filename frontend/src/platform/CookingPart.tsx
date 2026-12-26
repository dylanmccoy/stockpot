import { useEffect, useState, type ReactNode } from "react";
import type { Line } from "./api";
import { FLAGS } from "./ComponentLinks";
import type { CheckKind, Part } from "./cookSessionApi";
import {
  GroupSwitch,
  LayoutSwitch,
  TraceStatus,
  useDiagramReading,
} from "./diagramReading";
import { EngineeringTable } from "./EngineeringTable";
import { doubtsOf } from "./LineTags";
import type { MealWarning } from "./mealApi";
import { useMode } from "./mode";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { TabList, TabPanel, Tabs } from "./parts/Tabs";
import { Tag } from "./parts/Tag";
import { amountNeeded, type PlanUse } from "./PlanBatches";
import { planNotes } from "./planNotes";
import { readable, readableAdjustment } from "./readableAmount";
import { Grouped } from "./recipe/Grouped";
import { FORMAT_LABEL } from "./RecipeProse";
import { servingsText } from "./recipe/servings";
import { PlanNote } from "./recipe/Words";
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
      <strong className="font-bold">{use.title ?? use.label}</strong> ·{" "}
      {amountNeeded(use)}
      {!!from.length && " · " + from.join(", ")}
      {noMethod ? (
        <p className="font-semibold">
          No recipe is linked, so there is no method for it here.
        </p>
      ) : (
        supply?.unresolved !== "0" &&
        use.flags.map((flag) => (
          <p key={flag} className="font-semibold">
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

/** The plan gives a step the amount of the whole line, and the step may take only a part of it. */
const inStep = (adjustment: string) =>
  readableAdjustment(adjustment) +
  (/^Use .* · [^·]*\d/.test(adjustment) ? " in all" : "");

/** How one line stands. */
export type LineCheck = {
  /** Finds its box again, to give it the focus. */
  id: string;
  checked: boolean;
  /** What is not saved about it. */
  note?: string;
  /** That change is on its way. */
  sending?: boolean;
  /** It waits for a choice, so a tap changes nothing now. */
  held?: boolean;
  /** Absent once the cook has ended. */
  onCheck?: (checked: boolean) => void;
};

/**
 * What is not saved about a line. Most checks are saved at once, and the lines below would jump
 * down and back each time. So it takes room only once that fails or lasts.
 */
function Unsaved({
  sending,
  children,
}: {
  sending?: boolean;
  children: string;
}) {
  const [shown, show] = useState(!sending);
  if (!sending && !shown) show(true);
  useEffect(() => {
    const lasts = setTimeout(() => show(true), 1000);
    return () => clearTimeout(lasts);
  }, []);
  return (
    <span className={shown ? "block text-sm font-semibold" : "sr-only"}>
      {" "}
      {children}
    </span>
  );
}

/** One line with its box. A tap anywhere on it checks it. */
function CheckLine({
  kind,
  line,
  number,
  dish,
  plan,
  check: { id, checked, note, sending, held, onCheck },
}: {
  kind: CheckKind;
  line: Line;
  number: number;
  dish: string;
  /** What the plan makes of it, beside the words of the recipe. */
  plan: string[];
  check: LineCheck;
}) {
  const { dev } = useMode();
  const doubts = doubtsOf(line);
  const words = (
    <>
      {kind === "step" && (
        <span aria-hidden={!!onCheck} className="font-bold">
          {number}.{" "}
        </span>
      )}
      {line.text}
      {!onCheck && checked && <span className="font-semibold"> · Checked</span>}
      {line.optional && !/\boptional\b/i.test(line.text) && (
        <>
          {" "}
          <Tag>Optional</Tag>
        </>
      )}
      {!!doubts.length &&
        (dev ? doubts : ["Check this yourself"]).map((text) => (
          <span key={text}>
            {" "}
            <Tag strong>{text}</Tag>
          </span>
        ))}
      {plan.map((text) => (
        <span key={text} className="block">
          {" "}
          <PlanNote>{text}</PlanNote>
        </span>
      ))}
    </>
  );
  // The first one in sight keeps its place when something above it changes.
  return (
    <li data-cook-line className="border-b border-line last:border-b-0">
      {onCheck ? (
        <Checkbox
          id={id}
          checked={checked}
          // Disabling it would drop the focus, although nobody here did anything.
          aria-disabled={held || undefined}
          onChange={(e) => held || onCheck(e.target.checked)}
          className="min-w-full wrap-anywhere"
        >
          <span className="sr-only">
            {kind === "step" ? "Step" : "Ingredient"} {number} of {dish}:{" "}
          </span>
          {words}
          {note && <Unsaved sending={sending}>{note}</Unsaved>}
        </Checkbox>
      ) : (
        <div className="py-2 wrap-anywhere">{words}</div>
      )}
    </li>
  );
}

export type View = "recipe" | "diagram";

/** One dish or batch as it was pinned, with a box at each line. */
export function CookingPart({
  part,
  warnings,
  tooManyPaths,
  view,
  onView,
  options,
  onOptions,
  children,
  check,
}: {
  part: Part;
  /** What the plan warned about, for the whole cook. */
  warnings: MealWarning[];
  /** The plan linked too many recipes to work any of them out. */
  tooManyPaths: boolean;
  view: View;
  onView: (view: View) => void;
  /** Whether “…” of the diagram is open. Until someone presses it, it is only in dev mode. */
  options: boolean | null;
  onOptions: (open: boolean) => void;
  /** Something about the whole dish, under its name. */
  children?: ReactNode;
  check: (kind: CheckKind, line: Line) => LineCheck;
}) {
  const { plan, batch, uses } = part;
  const { document } = plan;
  const scale = plan.scale ?? "1";
  const size = servingsText(scale, document.servings ?? null);
  const graph = document.engineering;
  const { dev } = useMode();
  const finished = !!graph?.complete;
  const reading = useDiagramReading(finished && view === "diagram");
  const open = options ?? dev;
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

  /** The lines of one field under their group titles, numbered as in the recipe. */
  const lines = (kind: CheckKind) => {
    const all = kind === "step" ? document.steps : document.ingredients;
    return (
      <Grouped
        lines={all}
        groups={
          kind === "step"
            ? document.instruction_groups
            : document.ingredient_groups
        }
        list={(some) => (
          <ul className={kind === "step" ? "text-lg" : ""}>
            {some.map((line) => (
              <CheckLine
                key={line.id}
                kind={kind}
                line={line}
                number={all.indexOf(line) + 1}
                dish={part.name}
                plan={
                  kind === "step"
                    ? (adjusted.get(line.id) ?? []).map(inStep)
                    : (notes?.get(line.id!) ?? []).map(({ text }) => text)
                }
                check={check(kind, line)}
              />
            ))}
          </ul>
        )}
      />
    );
  };
  const checks = (
    <div className="grid gap-6 md:grid-cols-5 md:gap-12">
      <section aria-label="Ingredients" className="md:col-span-2">
        <h3 className="pb-1 text-lg font-bold">Ingredients</h3>
        {document.ingredients.length ? (
          lines("ingredient")
        ) : (
          <p>No ingredient lines.</p>
        )}
      </section>
      <section aria-label="Steps" className="md:col-span-3">
        <h3 className="pb-1 text-lg font-bold">Steps</h3>
        {document.steps.length ? (
          lines("step")
        ) : (
          <p>Incomplete recipe · Steps are missing.</p>
        )}
      </section>
    </div>
  );
  const drawn = {
    document,
    tools: open,
    scaled: plan.engineering_inputs,
    scale,
    size,
    changedResults: plan.changed_results,
    notes,
    selection: reading.selection,
    onSelect: reading.select,
    collapsed: reading.collapsed,
    onToggleGroup: reading.toggleGroup,
  };
  const diagram = (
    <>
      <Button
        icon
        look="bare"
        aria-label="Diagram options"
        aria-expanded={open}
        onClick={() => onOptions(!open)}
        className="justify-self-end"
      >
        …
      </Button>
      {open && <LayoutSwitch reading={reading} />}
      {open && <GroupSwitch document={document} reading={reading} />}
      <TraceStatus document={document} reading={reading} />
      {reading.layout === "table" ? (
        <EngineeringTable {...drawn} />
      ) : (
        <VerticalStages {...drawn} />
      )}
    </>
  );

  return (
    <section aria-label={part.name}>
      <Tabs
        value={finished ? view : "recipe"}
        onValueChange={(next) => onView(next as View)}
      >
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div>
              <h2 className="text-xl leading-snug font-bold wrap-anywhere">
                {part.name}
              </h2>
              {!batch?.problem && plan.scale && (
                <p>
                  For {size}
                  {batch?.total &&
                    `, making ${readable(batch.total, batch.unit)} ${batch.unit}`}
                </p>
              )}
            </div>
            {finished && (
              <TabList
                label="Show"
                tabs={[
                  { value: "recipe", name: FORMAT_LABEL.traditional },
                  { value: "diagram", name: FORMAT_LABEL.engineering },
                ]}
              />
            )}
          </div>
          {children}
          {(batch?.problem || !plan.scale) && (
            <p className="font-semibold">
              This batch could not be scaled, so amounts show the recipe as
              written.
            </p>
          )}
          {tooManyPaths && (
            <p className="font-semibold">
              This plan links too many recipes, so none of their methods are
              here.
            </p>
          )}
          {!!concerns.length && (
            <Card tone="notice" className="grid gap-1 px-4 py-3">
              <h3 className="font-bold">Check these yourself</h3>
              <ul className="list-disc pl-5">
                {concerns.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            </Card>
          )}
          {finished ? (
            <>
              {/* Both hold controls, so Tab does not stop at the panel itself. */}
              <TabPanel value="recipe" tabIndex={-1}>
                {checks}
              </TabPanel>
              <TabPanel value="diagram" tabIndex={-1}>
                <div className="grid gap-4">
                  {diagram}
                  {checks}
                </div>
              </TabPanel>
            </>
          ) : (
            checks
          )}
          {!!uses.length && (
            <section aria-label="Linked recipes">
              <h3 className="pb-1 text-lg font-bold">Linked recipes</h3>
              <ul className="grid gap-2">
                {uses.map((use) => (
                  <UseLine key={JSON.stringify(use.path)} use={use} />
                ))}
              </ul>
            </section>
          )}
        </div>
      </Tabs>
    </section>
  );
}
