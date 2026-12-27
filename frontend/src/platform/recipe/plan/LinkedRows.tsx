import {
  choiceAt,
  forBatch,
  isSeparate,
  pinOf,
  withChoice,
  withVersion,
} from "../../batchChoices";
import { FLAGS, yieldText } from "../../ComponentLinks";
import { stateWords } from "../../foodState";
import { Button } from "../../parts/Button";
import { Checkbox } from "../../parts/Checkbox";
import { AmountInput, Input } from "../../parts/Field";
import { More } from "../../parts/More";
import { Radio } from "../../parts/Radio";
import {
  amountNeeded,
  batchProblem,
  pathNames,
  type ComponentChoice,
  type PlanBatch,
  type PlanUse,
} from "../../PlanBatches";
import { REVIEW, type Sourcing } from "../../PreparedStock";
import { readable } from "../../readableAmount";
import { recorded } from "../../stockLevels";
import type { Plan } from "./choices";
import { AmountMode } from "./NeedSettings";
import { plannedAmount, Row, StatusWord } from "./Row";

type Change = (next: ComponentChoice[]) => void;

/** Where the portion comes from, such as “50 g from stock, 50 g to make”. */
function sources({ supply }: PlanUse) {
  if (!supply) return "";
  const of = (amount: string, words: string) =>
    amount !== "0" &&
    `${readable(amount, supply.unit)} ${supply.unit} ${words}`;
  return [
    of(supply.stored, "from stock"),
    of(supply.bought, "to buy"),
    of(supply.made, "to make"),
    of(supply.unresolved, "not settled"),
  ]
    .filter(Boolean)
    .join(", ");
}

const SOURCES: Array<[Sourcing, string]> = [
  ["make", "Use what there is and make the rest"],
  ["buy", "Use what there is and buy the rest"],
  ["make_all", "Make all of it"],
];

/** Why the choice of a linked recipe is not worked out, in words. */
function trouble(use: PlanUse, batch?: PlanBatch) {
  if (use.supply?.unresolved === "0") return [];
  if (use.flags.length) return use.flags.map((flag) => FLAGS[flag] ?? flag);
  return batch?.problem
    ? [
        batch.problem === "incompatible"
          ? "Another use in its batch is blocked."
          : batchProblem(batch),
      ]
    : [];
}

function Supply({
  use,
  name,
  choices,
  onChange,
  usable,
}: {
  use: PlanUse;
  name: string;
  choices: ComponentChoice[];
  onChange: Change;
  usable: NonNullable<Plan["prepared_stock"]>;
}) {
  const supply = use.supply!;
  const choice = choiceAt(choices, use.path);
  const { food, unit } = supply;
  const sourcing = choice ? (choice.sourcing ?? "make") : supply.sourcing;
  const yieldUnit = use.reviewed?.output?.yield?.unit;
  const set = (patch: Partial<ComponentChoice>) =>
    onChange(withChoice(choices, pinOf(use), () => patch));
  const unused = supply.review.length
    ? supply.recorded.filter(
        (row) =>
          !usable.some(
            (balance) =>
              balance.food_id === food?.id &&
              balance.unit === row.unit &&
              balance.state === row.state &&
              balance.basis === row.basis,
          ),
      )
    : [];
  return (
    <>
      <fieldset className="grid gap-1">
        <legend className="font-semibold">Where {name} comes from</legend>
        {SOURCES.map(([value, words]) => (
          <Radio
            key={value}
            name={"source:" + JSON.stringify(use.path)}
            checked={sourcing === value}
            disabled={value === "buy" && !food}
            onChange={() =>
              set({
                sourcing: value === "make" ? undefined : value,
                ...(value === "make_all" && { stock_amount: undefined }),
              })
            }
          >
            {words}
          </Radio>
        ))}
        {!food && (
          <p className="text-sm text-quiet">
            To buy it, say in {use.title ?? use.label} which food it makes.
          </p>
        )}
      </fieldset>
      {supply.review.length > 0 && (
        <p>
          {supply.review.map((reason) => REVIEW[reason] ?? reason).join(". ")}.
          {unused.map((row, i) => (
            <span key={i}>
              {" "}
              Not counted: {recorded(row.value, row.unit)}{" "}
              {stateWords(row.state)} {row.basis}
              {!!row.stale && ", which needs a count"}.
            </span>
          ))}
        </p>
      )}
      {supply.held !== "0" && (
        <div className="grid justify-items-start gap-2">
          <p>
            {readable(supply.held, unit)} {unit} is set aside but not needed.
          </p>
          <Button onClick={() => set({ stock_amount: undefined })}>
            Take only what {name} needs
          </Button>
        </div>
      )}
      <div className="grid items-start gap-3 md:grid-cols-2">
        {food && sourcing !== "make_all" && supply.coverage !== "always" && (
          <AmountInput
            label={`From stock for ${name}, in ${unit}`}
            hint="Left empty, it takes what there is."
            value={choice?.stock_amount}
            maxLength={32}
            onEdit={(amount) => set({ stock_amount: amount || undefined })}
          />
        )}
        {yieldUnit && (
          <AmountInput
            label={`Extra ${name} to make, in ${yieldUnit}`}
            value={choice?.extra_amount}
            maxLength={32}
            onEdit={(amount) =>
              set({
                extra_amount: amount || undefined,
                ...(!amount && { retained_food_id: undefined }),
              })
            }
          />
        )}
      </div>
      {yieldUnit && food && (
        <Checkbox
          checked={!!choice?.retained_food_id}
          disabled={!choice?.extra_amount}
          onChange={(e) =>
            set({ retained_food_id: e.target.checked ? food.id : undefined })
          }
        >
          Keep the extra as {food.name}
          {!choice?.extra_amount && (
            <span className="text-sm"> · first say how much extra</span>
          )}
        </Checkbox>
      )}
    </>
  );
}

/** The recipes that this one links to: where each comes from, and what a batch of it takes. */
export function LinkedRows({
  plan,
  choices,
  open,
  onOpen,
  onChange,
}: {
  plan: Plan;
  choices: ComponentChoice[];
  /** The row that shows its settings. */
  open: string | null;
  /** Left out where nothing can be changed. */
  onOpen?: (row: string) => void;
  onChange: Change;
}) {
  const uses = plan.uses ?? [];
  if (!uses.length && !plan.expansion?.problem) return null;
  const names = pathNames(uses);
  const name = (path: string[]) =>
    names.get(JSON.stringify(path)) ?? "Linked recipe";
  return (
    <section aria-label="Recipes in this one" className="grid gap-1">
      <h3 className="text-lg font-bold">Recipes in this one</h3>
      {plan.expansion?.problem && (
        <p>There are too many linked recipes to work them out.</p>
      )}
      <ul>
        {uses.map((use) => {
          const at = "use:" + JSON.stringify(use.path);
          const batch = plan.batches?.find((b) => b.batch_id === use.batch_id);
          const blocked = trouble(use, batch);
          const { current, reviewed } = use;
          const newer = use.flags.includes("changed") && current?.output;
          // Stock can supply a use whose amount or yield cannot be worked out.
          const settable =
            !!use.revision_id &&
            !!use.output_id &&
            use.flags.every(
              (flag) => flag === "incompatible" || flag === "unknown_yield",
            );
          return (
            <Row
              key={at}
              food={name(use.path)}
              amount={[amountNeeded(use), sources(use)]
                .filter(Boolean)
                .join(" · ")}
              status={blocked.length ? "unsure" : undefined}
              open={open === at}
              onOpen={onOpen && settable ? () => onOpen(at) : undefined}
              note={
                (blocked.length > 0 || newer) && (
                  <>
                    {blocked.map((why) => (
                      <p key={why}>{why}</p>
                    ))}
                    {newer && (
                      <>
                        <p className="text-sm text-quiet">
                          {reviewed?.output
                            ? `It made ${yieldText(reviewed.output)}, and makes ${yieldText(newer)} now.`
                            : `It makes ${yieldText(newer)} now.`}
                        </p>
                        {onOpen && (
                          <Button
                            onClick={() =>
                              onChange(
                                withVersion(choices, use, current.revision_id),
                              )
                            }
                          >
                            Use the newer {name(use.path)}
                          </Button>
                        )}
                      </>
                    )}
                  </>
                )
              }
            >
              {use.supply && (
                <Supply
                  use={use}
                  name={name(use.path)}
                  choices={choices}
                  onChange={onChange}
                  usable={plan.prepared_stock ?? []}
                />
              )}
              {use.batch_id && (
                <Checkbox
                  checked={isSeparate(choices, use)}
                  onChange={(e) =>
                    onChange(
                      withChoice(choices, pinOf(use), () => ({
                        separate: e.target.checked,
                      })),
                    )
                  }
                >
                  Make a separate batch for {name(use.path)}
                </Checkbox>
              )}
              <More title="How it is measured">
                <Input
                  label={`How ${name(use.path)} is measured`}
                  value={choiceAt(choices, use.path)?.measurement_context ?? ""}
                  maxLength={300}
                  onChange={(e) =>
                    onChange(
                      withChoice(choices, pinOf(use), () => ({
                        measurement_context: e.target.value,
                      })),
                    )
                  }
                />
              </More>
            </Row>
          );
        })}
      </ul>
      {uses.some(({ supply }) => supply && supply.stored !== "0") && (
        <p className="py-2 text-sm text-quiet">
          What comes from stock is taken at Finish, and not before.
        </p>
      )}
      {plan.batches?.map((batch) => (
        <Batch
          key={batch.batch_id}
          batch={batch}
          of={batch.paths.map(name).join(", ")}
          lines={plan.summary?.lines ?? []}
          choices={choices}
          open={open}
          onOpen={onOpen}
          onChange={onChange}
        />
      ))}
    </section>
  );
}

/** What one batch takes. Uses of the same sauce share a batch. */
function Batch({
  batch,
  of,
  lines,
  choices,
  open,
  onOpen,
  onChange,
}: {
  batch: PlanBatch;
  /** The uses that share it. */
  of: string;
  lines: NonNullable<Plan["summary"]>["lines"];
  choices: ComponentChoice[];
  open: string | null;
  onOpen?: (row: string) => void;
  onChange: Change;
}) {
  // All of it comes from stock or from a shop, or its trouble stands with its use.
  if (batch.problem || !batch.inputs.length) return null;
  const amount = (raw: string | null | undefined) =>
    raw && `${readable(raw, batch.unit)} ${batch.unit}`;
  return (
    <div className="grid gap-1 rounded-xl border border-line px-4 pt-3">
      <h4 className="font-bold">
        To make {amount(batch.total)} of {of}
      </h4>
      {batch.extra && batch.extra !== "0" && (
        <p className="text-sm text-quiet">
          With {amount(batch.extra)} extra
          {batch.retained?.map(
            ({ food, amount: kept }) => `, ${amount(kept)} to keep as ${food}`,
          )}
        </p>
      )}
      <ul>
        {batch.inputs.map((input) => {
          const at = `line:${batch.batch_id}:${input.requirement_id}`;
          const line = lines.find(
            (each) =>
              each.batch_id === batch.batch_id &&
              each.requirement_id === input.requirement_id,
          );
          const food = line?.food ?? input.food;
          const waits = input.pending && input.proposed;
          const selection =
            choiceAt(choices, batch.paths[0])?.selections[
              input.requirement_id
            ] ?? input.selection;
          const set = (next: typeof selection) =>
            onChange(forBatch(choices, batch, input.requirement_id, next));
          return (
            <Row
              key={at}
              food={food}
              amount={
                waits
                  ? ""
                  : [
                      plannedAmount(input.original, input, line?.display),
                      input.set_by_recipe && "set by the recipe",
                    ]
                      .filter(Boolean)
                      .join(", ")
              }
              status={input.included ? (line?.status ?? "unsure") : "left_out"}
              open={open === at}
              onOpen={onOpen && (() => onOpen(at))}
              note={
                waits && (
                  <>
                    <p>
                      This batch has another size, and the recipe asks to check
                      the amount then.
                    </p>
                    {onOpen && (
                      // The amount on the button, not one that was picked below it.
                      <Button onClick={() => set(input.selection)}>
                        Use {plannedAmount(input.original, waits)} {input.food}
                      </Button>
                    )}
                  </>
                )
              }
            >
              <AmountMode
                food={`${input.food} for ${of}`}
                selection={selection}
                recipeScales={input.recipe_scaling}
                onChange={(patch) => set({ ...selection, ...patch })}
              />
            </Row>
          );
        })}
      </ul>
      {batch.unresolved.map(({ text }) => (
        <div key={text} className="flex items-center gap-3 pb-3">
          <span className="grow">{text}</span>
          <StatusWord status="unsure" />
        </div>
      ))}
    </div>
  );
}
