import { LinkReview, useLinkStates, yieldText } from "../ComponentLinks";
import type { Recipe } from "../api";
import { NOT_WORKED_OUT } from "../EngineeringTable";
import type { PlannedBatch } from "../mealApi";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Problem } from "../parts/Section";
import { amountNeeded, batchProblem } from "../PlanBatches";
import { yieldNote } from "../planNotes";
import { typedAmount } from "../readableAmount";
import { Grouped } from "./Grouped";
import { IngredientLine } from "./Ingredients";
import type { Marks } from "./marks";
import { sameScale } from "./servings";
import { mayHave, uncounted } from "./shoppingWords";
import type { AmountsOnPage } from "./useAmounts";
import { Mark } from "./Words";
import "../ComponentLinks.css";

const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** What the recipe makes for others to use, and the recipes it uses with their ingredients. */
export function LinkedRecipes({
  recipe: { document, archived },
  amounts: { shown, loading, retry },
  marks,
  kitchen,
  onOpen,
}: {
  recipe: Recipe;
  amounts: Pick<AmountsOnPage, "shown" | "loading" | "retry">;
  marks: Marks;
  kitchen: boolean;
  onOpen: (recipeId: string) => void;
}) {
  const outputs = document.outputs ?? [];
  const uses = document.components ?? [];
  const { error, answered, stateOf } = useLinkStates(uses);
  if (!outputs.length && !uses.length) return null;
  const { plan, linked, linkedError } = shown;
  const batches = linked?.dishes[0]?.batches ?? [];
  const planned = linked?.dishes[0]?.uses ?? plan?.uses ?? [];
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
        const maybe = need && uncounted(need);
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
            {action && <p className="text-quiet">Used by {action.label}</p>}
            {batches
              .filter(({ paths }) => paths.some((path) => path[0] === use.id))
              .map((batch) => (
                <Batch
                  key={batch.batch_id}
                  batch={batch}
                  from={use.id}
                  marks={marks}
                />
              ))}
            {!linked && loading && !archived && (
              <p role="status">Working out its ingredients…</p>
            )}
            {state && (
              <div data-old>
                <LinkReview state={state} />
              </div>
            )}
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
    </section>
  );
}

/** The ingredients of one batch. Uses of the same sauce share a batch, so each says the whole of it. */
function Batch({
  batch,
  from,
  marks,
}: {
  batch: PlannedBatch;
  /** The link of the open recipe that leads here. */
  from: string;
  marks: Marks;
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
            {lines.map((line) => (
              <IngredientLine
                key={line.id}
                line={line}
                document={document}
                plan={scale && batch.requirements ? { ...batch, scale } : null}
                scale={scale ?? "1"}
                servings={document.servings ?? null}
                marks={[
                  ...new Set(own.flatMap((path) => marks(path, line.id))),
                ]}
              />
            ))}
          </ul>
        )}
      />
    </div>
  );
}
