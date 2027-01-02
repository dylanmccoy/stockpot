import { useRef, useState } from "react";
import { LinkReview, useLinkStates, yieldText } from "../ComponentLinks";
import type { Recipe } from "../api";
import { NOT_WORKED_OUT } from "../planAmounts";
import type { PlannedBatch } from "../mealApi";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Problem } from "../parts/Section";
import { amountNeeded, batchProblem } from "../PlanBatches";
import { yieldNote } from "../planNotes";
import { typedAmount } from "../readableAmount";
import { Grouped } from "./Grouped";
import { IngredientLine } from "./Ingredients";
import { LinkedLineSheet, type LinkedLine } from "./LinkedLineSheet";
import { reasonWords } from "./line/reasonWords";
import { useLeaving } from "./line/useLeaving";
import type { Settling } from "./line/useSettling";
import { AboutFood } from "./line/WhyUnsure";
import { NOT_SURE, type Marks, type Reasons } from "./marks";
import type { ToolName } from "./RecipeTools";
import { sameScale } from "./servings";
import { mayHave, uncounted } from "./shoppingWords";
import { usesOf, type AmountsOnPage } from "./useAmounts";
import { Mark } from "./Words";

const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** What the recipe makes for others to use, and the recipes it uses with their ingredients. */
export function LinkedRecipes({
  recipe: { document, archived },
  amounts: { shown, loading, retry },
  marks,
  reasons,
  opening,
  kitchen,
  settling,
  onTool,
  onOpen,
}: {
  recipe: Recipe;
  amounts: Pick<AmountsOnPage, "shown" | "loading" | "retry">;
  marks: Marks;
  reasons: Reasons;
  /** Nothing can be pressed yet, so the lines are only words. */
  opening: boolean;
  kitchen: boolean;
  settling: Settling;
  /** Opens a tool of the recipe, below it. */
  onTool: (tool: ToolName) => void;
  onOpen: (recipeId: string) => void;
}) {
  // It stays while its sheet closes, and while the amounts are read again.
  const [chosen, choose] = useState<LinkedLine | null>(null);
  const [isOpen, setOpen] = useState(false);
  const from = useRef<HTMLElement>(null);
  const leads = useLeaving(onTool);
  const outputs = document.outputs ?? [];
  const uses = document.components ?? [];
  const { error, answered, stateOf } = useLinkStates(uses);
  if (!outputs.length && !uses.length) return null;
  const { plan, linked, linkedError } = shown;
  const batches = linked?.dishes[0]?.batches ?? [];
  const planned = usesOf(shown);
  return (
    <section
      aria-label="Outputs and linked recipes"
      aria-busy={!answered}
      className="grid gap-3"
    >
      <h2 className="text-xl font-bold">
        {uses.length ? "Linked recipes" : "What it makes"}
      </h2>
      {error && <Problem>{error}</Problem>}
      {linkedError && !archived && (
        <div className="flex flex-wrap items-center gap-3">
          <Problem>{linkedError}</Problem>
          <Button onClick={retry}>Try again</Button>
        </div>
      )}
      {outputs.length > 0 && (
        <ul>
          {outputs.map((output) => {
            const scaled = plan && yieldNote(output, plan);
            const unknown = scaled === NOT_WORKED_OUT;
            return (
              <li key={output.id}>
                Makes {output.label} —{" "}
                {(!unknown && scaled) || yieldText(output)}
                {unknown &&
                  (sameScale(shown.scale, "1")
                    ? " as written"
                    : " (not scaled)")}
              </li>
            );
          })}
        </ul>
      )}
      {uses.map((use) => {
        const state = stateOf(use);
        const action = document.engineering?.actions.find(
          (each) => each.id === use.action_id,
        );
        const need = planned.find((each) => same(each.path, [use.id]));
        const why = reasons([use.id], null);
        const maybe =
          need &&
          !why.some(({ cause }) => cause === "maybe_made") &&
          uncounted(need);
        return (
          <Card key={use.id} className="grid gap-2 p-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 className="font-bold">
                {need
                  ? amountNeeded(need)
                  : `${typedAmount(use.amount, use.unit)} ${use.unit}`}{" "}
                of {use.label}
                {!need && !sameScale(shown.scale, "1") && " (not scaled)"}
              </h3>
              {marks([use.id], null).map((mark) => (
                <Mark key={mark}>{mark}</Mark>
              ))}
            </div>
            {maybe && <p className="font-semibold">{mayHave([maybe])}</p>}
            {why.map((reason) => (
              <div key={reason.cause + ":" + (reason.food?.id ?? "")}>
                <p className="font-semibold">{reasonWords(reason, null)}</p>
                {reason.cause === "maybe_made" && reason.food && !kitchen && (
                  <AboutFood food={reason.food} />
                )}
              </div>
            ))}
            {action && <p className="text-quiet">Used by {action.label}</p>}
            {batches
              .filter(({ paths }) => paths.some((path) => path[0] === use.id))
              .map((batch) => (
                <Batch
                  key={batch.batch_id}
                  batch={batch}
                  from={use.id}
                  marks={marks}
                  onOpen={
                    opening
                      ? undefined
                      : (line, button) => {
                          from.current = button;
                          leads.start();
                          choose(line);
                          setOpen(true);
                        }
                  }
                />
              ))}
            {!linked && loading && !archived && (
              <p role="status">Working out its ingredients…</p>
            )}
            {state && <LinkReview state={state} />}
            {state?.current && !kitchen && (
              <Button
                className="justify-self-start"
                onClick={() => onOpen(use.recipe_id!)}
              >
                Open {state.current.title}
              </Button>
            )}
          </Card>
        );
      })}
      {chosen && (
        <LinkedLineSheet
          {...chosen}
          reasons={reasons}
          fixed={kitchen || !!archived}
          settling={settling}
          onLeave={(to) => {
            setOpen(false);
            leads.to(to);
          }}
          leadsTo={leads.place}
          onOpenRecipe={kitchen ? undefined : onOpen}
          open={isOpen}
          onClose={() => setOpen(false)}
          from={from}
        />
      )}
    </section>
  );
}

/** The ingredients of one batch. Uses of the same sauce share a batch, so each says the whole of it. */
function Batch({
  batch,
  from,
  marks,
  onOpen,
}: {
  batch: PlannedBatch;
  /** The link of the open recipe that leads here. */
  from: string;
  marks: Marks;
  /** Opens why a line is “Not sure”. Any other line is only words. */
  onOpen?: (line: LinkedLine, from: HTMLElement) => void;
}) {
  const { document, title, paths, scale, problem } = batch;
  const own = paths.filter((path) => path[0] === from);
  const deeper = own.every((path) => path.length > 1);
  const shared = paths.length > own.length || own.length > 1;
  return (
    <div className="grid gap-1">
      {(deeper || shared) && (
        <p className="font-semibold">
          {title}
          {shared && ", one batch for every use of it"}
        </p>
      )}
      {(problem || !scale) && (
        <p>
          {problem
            ? batchProblem(batch)
            : "Its amounts could not be worked out, so they are as written."}
        </p>
      )}
      <Grouped
        lines={document.ingredients}
        groups={document.ingredient_groups}
        list={(lines) => (
          <ul>
            {lines.map((line) => {
              const found = [
                ...new Set(own.flatMap((path) => marks(path, line.id))),
              ];
              return (
                <IngredientLine
                  key={line.id}
                  line={line}
                  document={document}
                  plan={
                    scale && batch.requirements ? { ...batch, scale } : null
                  }
                  scale={scale ?? "1"}
                  servings={document.servings ?? null}
                  marks={found}
                  onOpen={
                    onOpen && found.includes(NOT_SURE)
                      ? (button) =>
                          onOpen(
                            {
                              ...{ line, paths: own, title },
                              recipeId: batch.recipe_id,
                              words: button.textContent ?? line.text,
                            },
                            button,
                          )
                      : undefined
                  }
                />
              );
            })}
          </ul>
        )}
      />
    </div>
  );
}
