import type { RecipeOutput, Reply } from "./api";
import {
  choiceAt,
  forBatch,
  isSeparate,
  pinOf,
  withChoice,
  withVersion,
} from "./batchChoices";
import { FLAGS, yieldText } from "./ComponentLinks";
import {
  readable,
  readableFraction,
  readableText,
  typedAmount,
} from "./readableAmount";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { Input, Select } from "./parts/Field";
import {
  UseSupply,
  type PreparedBalance,
  type Sourcing,
  type Supply,
} from "./PreparedStock";

export type PlanSelection = {
  choice_id: string;
  included: boolean;
  inclusion_explicit: boolean;
  explicit: boolean;
  stock_food_id?: string | null;
  substitute: string | null;
  substitution_factor: string;
  scale_mode: "normal" | "fixed" | "custom";
  custom_factor: string;
  measurement_context?: string;
};
export type ComponentChoice = {
  path: string[];
  revision_id: string;
  output_id: string;
  separate: boolean;
  selections: Record<string, PlanSelection>;
  measurement_context: string;
  // Where the portion comes from. Each is left out while it holds its default.
  sourcing?: Sourcing;
  stock_amount?: string;
  extra_amount?: string;
  retained_food_id?: string;
};
type Snapshot = {
  revision_id: string;
  number: number;
  title: string;
  output: RecipeOutput | null;
};
export type PlanUse = {
  path: string[];
  label: string;
  title: string | null;
  revision_id: string | null;
  output_id: string | null;
  amount: string;
  unit: string;
  demand: string | null;
  demand_unit: string | null;
  separate: boolean;
  flags: string[];
  reviewed: Snapshot | null;
  current: Snapshot | null;
  batch_id: string | null;
  supply?: Supply;
};
type Amount = {
  display: string;
  estimated: boolean;
};
type BatchInput = {
  requirement_id: string;
  /** The line as the recipe has it. */
  original: string;
  food: string;
  included: boolean;
  optional: boolean;
  display: string | null;
  estimated: boolean | null;
  amount?: object | null;
  scale_factor?: string | null;
  selection: PlanSelection;
  /** Whether "normal" gives the line the recipe's own scaling, not simply the batch scale. */
  recipe_scaling: boolean;
  /** The recipe holds the line at one amount at every batch scale, and that applies now. */
  set_by_recipe: boolean;
  pending: "custom_scale" | null;
  proposed: Amount | null;
};
export type PlanBatch = {
  batch_id: string;
  recipe_id: string;
  revision_id: string;
  output_id: string;
  title: string;
  output_label: string;
  paths: string[][];
  total: string | null;
  unit: string;
  yield: { amount: string; unit: string };
  scale: string | null;
  problem: "incompatible" | "scale_conflict" | "scale_limit" | null;
  extra?: string | null;
  retained?: Array<{ path: string[]; amount: string; food: string }>;
  inputs: BatchInput[];
  unresolved: Array<{
    ingredient_id: string;
    text: string;
    fragments?: string[];
  }>;
};
export type PlanExpansion = {
  component_choices?: ComponentChoice[];
  uses?: PlanUse[];
  batches?: PlanBatch[];
  prepared_stock?: PreparedBalance[];
  expansion?: Reply<"PlanExpansion">;
};

const PROBLEMS = {
  incompatible: "A use in this batch cannot be converted to the yield unit.",
  scale_conflict: "The recipe's fixed amounts exceed this batch size.",
  scale_limit: "This needs more than 1000 batches.",
};

/** Why a batch with a problem is not expanded. A limit without a scale had no number to show. */
export const batchProblem = (batch: PlanBatch) =>
  batch.problem === "scale_limit" && !batch.scale
    ? "This batch's amount is too precise to calculate."
    : PROBLEMS[batch.problem!];

const key = (path: string[]) => JSON.stringify(path);

/** How much a use needs at the planned scale. A use that nothing scaled reads as the recipe has it. */
export function amountNeeded({ demand, demand_unit, supply, ...use }: PlanUse) {
  if (demand) return readable(demand, demand_unit) + " " + demand_unit;
  if (supply && supply.needed !== "0")
    return readable(supply.needed, supply.unit) + " " + supply.unit;
  return typedAmount(use.amount) + " " + use.unit;
}

/** Each use's titles from the plan's recipe down, told apart when two read the same. */
export function pathNames(uses: PlanUse[]) {
  const found = new Map(uses.map((use) => [key(use.path), use]));
  const chain = (use: PlanUse, part: (u: PlanUse) => string) =>
    use.path
      .map((_, i) => found.get(key(use.path.slice(0, i + 1))))
      .map((step) => (step ? part(step) : ""))
      .join(" › ");
  const count = (names: string[], name: string) =>
    names.filter((other) => other === name).length;
  let names = uses.map((use) => chain(use, (u) => u.title ?? u.label));
  names = names.map((name, i) =>
    count(names, name) > 1
      ? chain(uses[i], (u) => (u.title ?? u.label) + " (" + u.label + ")")
      : name,
  );
  return new Map(
    uses.map((use, i) => [
      key(use.path),
      count(names, names[i]) > 1
        ? names[i] +
          " #" +
          (names.slice(0, i).filter((n) => n === names[i]).length + 1)
        : names[i],
    ]),
  );
}

export function PlanBatches({
  plan,
  choices,
  dish,
  outdated,
  onChange,
  onPreview,
  onMessage,
}: {
  plan: PlanExpansion;
  choices: ComponentChoice[];
  /** The dish of a meal these belong to. Every control carries its name. */
  dish: string;
  /** Whether the dish or its meal changed after these amounts were worked out. */
  outdated?: boolean;
  /** Keep the edit for the next preview or save. */
  onChange: (next: ComponentChoice[]) => void;
  /** Keep the edit and recalculate now, because it regroups batches. */
  onPreview: (next: ComponentChoice[]) => void;
  onMessage: (message: string) => void;
}) {
  const uses = plan.uses ?? [];
  const batches = plan.batches ?? [];
  if (!uses.length && !plan.expansion?.problem) return null;
  const names = pathNames(uses);
  const inDish = " in " + dish;
  const name = (path: string[]) =>
    (names.get(key(path)) ?? "Linked recipe") + inDish;
  const chosen = (path: string[]) => choiceAt(choices, path);

  return (
    <section aria-label={"Linked recipes" + inDish} className="grid gap-3">
      <h5 className="pt-2 text-lg font-bold">Linked recipes</h5>
      <p className="text-quiet">
        What these recipes need is part of the meal totals.
      </p>
      {outdated && (
        <Card tone="notice" className="px-4 py-3">
          <p>Out of date: these amounts are from before the last change.</p>
        </Card>
      )}
      {plan.expansion?.problem && (
        <p role="status">
          This plan links too many paths to expand, so no linked batches are
          shown.
        </p>
      )}
      <ul className="grid gap-4">
        {uses.map((use) => {
          const at = name(use.path);
          const changedHead = use.flags.includes("changed");
          const batch = batches.find((b) => b.batch_id === use.batch_id);
          // Stock can supply a use whose amount or yield cannot be expanded.
          const suppliable =
            !!use.revision_id &&
            !!use.output_id &&
            use.flags.every(
              (f) => f === "incompatible" || f === "unknown_yield",
            );
          const settled = use.supply?.unresolved === "0";
          return (
            <li
              key={key(use.path)}
              className="grid gap-2 border-t border-line pt-3"
            >
              <p>
                <strong className="font-bold">{at}</strong> · Needs{" "}
                {amountNeeded(use)}
              </p>
              {!settled &&
                use.flags.map((flag) => (
                  <p key={flag}>Not expanded · {FLAGS[flag] ?? flag}</p>
                ))}
              {batch?.problem && !use.flags.length && !settled && (
                <p>
                  Not expanded ·{" "}
                  {batch.problem === "incompatible"
                    ? "Another use in its batch is blocked."
                    : batchProblem(batch)}
                </p>
              )}
              {changedHead && use.reviewed && use.current ? (
                <dl className="grid gap-3 md:grid-cols-2">
                  {[
                    ["Last reviewed", use.reviewed] as const,
                    ["Current", use.current] as const,
                  ].map(([label, shown]) => (
                    <div key={label}>
                      <dt className="text-sm text-quiet">
                        {label} · Revision {shown.number}
                      </dt>
                      <dd>
                        {shown.output
                          ? shown.output.label + " — " + yieldText(shown.output)
                          : "Output removed"}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                use.reviewed?.output && (
                  <p>
                    {use.reviewed.output.label} —{" "}
                    {yieldText(use.reviewed.output)}
                  </p>
                )
              )}
              {changedHead && use.current?.output && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() =>
                      onPreview(
                        withVersion(choices, use, use.current!.revision_id),
                      )
                    }
                  >
                    Use current revision for {at}
                  </Button>
                  <Button
                    onClick={() =>
                      onMessage(
                        "Kept the reviewed revision for " +
                          at +
                          ". It stays unexpanded.",
                      )
                    }
                  >
                    Keep reviewed revision for {at}
                  </Button>
                </div>
              )}
              {use.supply && (
                <UseSupply
                  name={at}
                  recipe={use.title ?? use.label}
                  supply={use.supply}
                  choice={chosen(use.path)}
                  usable={plan.prepared_stock ?? []}
                  yieldUnit={
                    suppliable
                      ? (use.reviewed?.output?.yield?.unit ?? null)
                      : null
                  }
                  editable={suppliable}
                  onChange={(patch) =>
                    onChange(withChoice(choices, pinOf(use), () => patch))
                  }
                  onPreview={(patch) =>
                    onPreview(withChoice(choices, pinOf(use), () => patch))
                  }
                />
              )}
              {use.batch_id && (
                <Checkbox
                  checked={isSeparate(choices, use)}
                  onChange={(e) =>
                    onPreview(
                      withChoice(choices, pinOf(use), () => ({
                        separate: e.target.checked,
                      })),
                    )
                  }
                >
                  Make a separate batch for {at}
                </Checkbox>
              )}
              {(use.batch_id || (use.supply && suppliable)) && (
                <Input
                  label={`Measurement context for ${at} (optional)`}
                  className="max-w-text"
                  value={chosen(use.path)?.measurement_context ?? ""}
                  maxLength={300}
                  onChange={(e) =>
                    onChange(
                      withChoice(choices, pinOf(use), () => ({
                        measurement_context: e.target.value,
                      })),
                    )
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
      {batches.map((batch) => {
        const used = batch.paths.map(name).join(", ");
        // One food can be in several batches of a dinner.
        const inBatch = " for " + used;
        return (
          <fieldset
            key={batch.batch_id}
            className="grid gap-2 rounded-xl border border-line p-4"
          >
            <legend className="px-1 font-bold">
              {batch.title} batch for {used}
            </legend>
            {batch.problem ? (
              <p>Not expanded · {batchProblem(batch)}</p>
            ) : (
              <p>
                {batch.output_label} made here, not something to get ·{" "}
                {batch.total && readable(batch.total, batch.unit)} {batch.unit}{" "}
                · Scale {batch.scale && readableFraction(batch.scale)} of a{" "}
                {typedAmount(batch.yield.amount)} {batch.yield.unit} batch
              </p>
            )}
            {!batch.problem && batch.extra && batch.extra !== "0" && (
              <p>
                Includes {readable(batch.extra, batch.unit)} {batch.unit}{" "}
                planned extra
              </p>
            )}
            {batch.retained?.map((kept) => (
              <p key={key(kept.path)}>
                Plan to keep {readable(kept.amount, batch.unit)} {batch.unit} as{" "}
                {kept.food}
              </p>
            ))}
            <ul className="grid gap-3">
              {batch.inputs.map((input) => {
                const selection =
                  chosen(batch.paths[0])?.selections[input.requirement_id] ??
                  input.selection;
                const set = (patch: Partial<PlanSelection>) =>
                  onChange(
                    forBatch(choices, batch, input.requirement_id, {
                      ...selection,
                      ...patch,
                    }),
                  );
                const shown = input.pending ? input.proposed : input;
                return (
                  <li key={input.requirement_id} className="grid gap-2">
                    <p>
                      {!input.included && "Omitted · "}
                      {shown?.estimated && "Approximately "}
                      {shown?.display && readableText(shown.display)}{" "}
                      {input.food}
                      {input.optional && " · Optional"}
                      {input.set_by_recipe && " · Set by the recipe"}
                    </p>
                    {input.pending && (
                      <div className="grid justify-items-start gap-2">
                        <p>Waiting for your confirmation</p>
                        <Button
                          onClick={() =>
                            onPreview(
                              forBatch(
                                choices,
                                batch,
                                input.requirement_id,
                                // The amount on the button, not a factor picked below it.
                                input.selection,
                              ),
                            )
                          }
                        >
                          Confirm{" "}
                          {input.proposed &&
                            readableText(input.proposed.display)}{" "}
                          {input.food}
                          {inBatch}
                        </Button>
                      </div>
                    )}
                    <Select
                      label={`Scaling for ${input.food}${inBatch}`}
                      className="max-w-text"
                      value={selection.scale_mode}
                      onChange={(e) =>
                        set({
                          scale_mode: e.target
                            .value as PlanSelection["scale_mode"],
                        })
                      }
                    >
                      <option value="normal">
                        {input.recipe_scaling
                          ? "Use the recipe’s scaling"
                          : "Use batch scale"}
                      </option>
                      <option value="fixed">Keep original amount</option>
                      <option value="custom">Custom multiplier</option>
                    </Select>
                    {selection.scale_mode === "custom" && (
                      <Input
                        label={`Custom multiplier for ${input.food}${inBatch}`}
                        className="max-w-text"
                        value={selection.custom_factor}
                        maxLength={20}
                        onChange={(e) => set({ custom_factor: e.target.value })}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            {!!batch.unresolved.length && (
              <>
                <p className="font-semibold">Unresolved needs</p>
                <ul className="grid gap-1">
                  {batch.unresolved.map((line, i) => (
                    <li key={line.ingredient_id ?? i}>
                      {line.text}
                      {line.fragments?.map((fragment, j) => (
                        <span key={j}> · {fragment}</span>
                      ))}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </fieldset>
        );
      })}
    </section>
  );
}
