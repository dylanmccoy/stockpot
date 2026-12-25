import { useEffect, useRef, useState, type ComponentProps } from "react";
import { AmountBox } from "./AmountBox";
import { typedAmount } from "./readableAmount";
import type {
  ComponentUse,
  Document,
  RecipeOutput,
  RecipeSummary,
  Reply,
} from "./api";
import { SearchCut } from "./Catalog";
import { Button } from "./parts/Button";
import { AmountInput as AmountField, Input, Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem } from "./parts/Section";
import { errorText, usePanelRequest } from "./usePanelRequest";

type Snapshot = {
  revision_id: string;
  number: number;
  title: string;
  output: RecipeOutput | null;
  ingredients: string[];
  steps: string[];
};
export type LinkState = {
  id: string;
  flags: string[];
  reviewed: Snapshot | null;
  current: Snapshot | null;
};
type Food = Pick<Reply<"FoodResults">["foods"][number], "id" | "name">;

export const FLAGS: Record<string, string> = {
  unlinked: "Needs relinking",
  missing: "Linked recipe is unavailable",
  changed: "Changed since last review",
  archived: "Linked recipe is archived",
  missing_output: "Output was removed",
  unknown_yield: "Yield unknown",
  incompatible: "Unit does not match the yield",
  cycle: "Links back to a recipe above it",
};
// Above zero: a whole or decimal number, or a fraction of two of them.
export const AMOUNT =
  "[0-9]*[1-9][0-9]*(\\.[0-9]+)?|[0-9]+\\.[0-9]*[1-9][0-9]*|[0-9]*[1-9][0-9]*/[0-9]*[1-9][0-9]*";
const WHOLE_AMOUNT = new RegExp(`^(?:${AMOUNT})$`);
export const isAmount = (value: string) => WHOLE_AMOUNT.test(value);
export const NO_LABEL = "Name what this recipe makes, or remove it.";
export const yieldText = (output: Pick<RecipeOutput, "yield">) =>
  output.yield
    ? typedAmount(output.yield.amount, output.yield.unit) +
      " " +
      output.yield.unit
    : "yield unknown";
const temp = () => "temp:" + crypto.randomUUID();

export function AmountInput(props: ComponentProps<typeof AmountBox>) {
  return (
    <AmountBox
      pattern={AMOUNT}
      title="A number or fraction above zero"
      maxLength={32}
      {...props}
    />
  );
}

/** The server's view of each link. Only the answer to the latest question is kept. */
export function useLinkStates(uses: ComponentUse[]) {
  // Only what decides a flag is sent, so typing an amount asks nothing new.
  const question = JSON.stringify(
    uses.map((use) => ({
      id: use.id,
      recipe_id: use.recipe_id,
      revision_id: use.revision_id,
      output_id: use.output_id,
      unit: use.unit.trim(),
    })),
  );
  const [answer, setAnswer] = useState<{
    asked: ComponentUse[];
    states: LinkState[];
  }>({ asked: [], states: [] });
  const { read, error, setError } = usePanelRequest();
  useEffect(() => {
    if (question === "[]") return;
    let active = true;
    const asked = JSON.parse(question) as ComponentUse[];
    read<Reply<"ReviewedLinks">>("/components/review", {
      components: asked,
    }).then(
      (reviewed) => {
        if (!active || !reviewed) return;
        setAnswer({ asked, states: reviewed.links as LinkState[] });
        setError("");
      },
      (e) => {
        if (active) setError(errorText(e));
      },
    );
    return () => {
      active = false;
    };
  }, [question, read, setError]);
  // An answer describes the link it was asked about, not whatever the use points at now.
  return {
    error,
    /** There is nothing to wait for: every link has its answer, or none will come. */
    answered: !!error || JSON.stringify(answer.asked) === question,
    stateOf: (use: ComponentUse) =>
      answer.asked.some(
        (a) =>
          a.id === use.id &&
          a.recipe_id === use.recipe_id &&
          a.revision_id === use.revision_id &&
          a.output_id === use.output_id,
      )
        ? answer.states.find((s) => s.id === use.id)
        : undefined,
  };
}

function RevisionView({
  name,
  snapshot,
}: {
  name: string;
  snapshot: Snapshot;
}) {
  return (
    <section
      aria-label={name}
      className="grid content-start gap-2 rounded-lg border border-line p-3"
    >
      <h4 className="font-bold">{name}</h4>
      <p>
        Revision {snapshot.number} · {snapshot.title}
      </p>
      <p>
        {snapshot.output
          ? snapshot.output.label + " — " + yieldText(snapshot.output)
          : "Output removed"}
      </p>
      <ul className="list-disc pl-5">
        {snapshot.ingredients.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>
      <ol className="list-decimal pl-5">
        {snapshot.steps.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ol>
    </section>
  );
}

/** What to know about one link, and the recipe behind it as reviewed and as it is now. */
export function LinkReview({
  state,
  onAccept,
}: {
  state: LinkState;
  onAccept?: (revision: string) => void;
}) {
  const { reviewed, current } = state;
  const changed = state.flags.includes("changed");
  return (
    <div className="grid justify-items-start gap-2">
      {state.flags.length > 0 && (
        <ul>
          {state.flags.map((f) => (
            <li key={f} className="font-bold">
              {FLAGS[f]}
            </li>
          ))}
        </ul>
      )}
      {reviewed &&
        current &&
        (changed ? (
          <div className="grid w-full gap-3 md:grid-cols-2">
            <RevisionView name="Last reviewed revision" snapshot={reviewed} />
            <RevisionView name="Current revision" snapshot={current} />
          </div>
        ) : (
          <More title="Linked method" className="w-full">
            <RevisionView name="Current revision" snapshot={current} />
          </More>
        ))}
      {onAccept && changed && current?.output && (
        <Button onClick={() => onAccept(current.revision_id)}>
          Use current revision
        </Button>
      )}
    </div>
  );
}

function LinkPicker({
  recipeId,
  submit,
  onPick,
}: {
  recipeId?: string;
  submit: string;
  onPick: (child: RecipeSummary, output: RecipeOutput) => void;
}) {
  const [recipes, setRecipes] = useState<RecipeSummary[] | null>(null);
  const [childId, setChildId] = useState("");
  const [outputId, setOutputId] = useState("");
  const { read, error, setError } = usePanelRequest();
  useEffect(() => {
    let active = true;
    read<{ recipes: RecipeSummary[] }>("/recipes").then(
      (saved) => {
        if (active) setRecipes(saved?.recipes ?? null);
      },
      (e) => {
        if (active) setError(errorText(e));
      },
    );
    return () => {
      active = false;
    };
  }, [read, setError]);
  const offered = (recipes ?? []).filter(
    (r) => r.id !== recipeId && !r.archived && r.outputs.length,
  );
  const child = offered.find((r) => r.id === childId);
  const output = child?.outputs.find((o) => o.id === outputId);
  return (
    <div className="grid justify-items-start gap-3">
      {error && <Problem>{error}</Problem>}
      {recipes && !offered.length && (
        <p>Give another saved recipe an output before linking it.</p>
      )}
      <Select
        label="Recipe to link"
        className="w-full"
        value={childId}
        onChange={(e) => {
          setChildId(e.target.value);
          setOutputId("");
        }}
      >
        <option value="">Select recipe</option>
        {offered.map((r) => (
          <option key={r.id} value={r.id}>
            {r.title}
          </option>
        ))}
      </Select>
      <Select
        label="Output to use"
        className="w-full"
        value={outputId}
        onChange={(e) => setOutputId(e.target.value)}
      >
        <option value="">Select output</option>
        {child?.outputs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label} — {yieldText(o)}
          </option>
        ))}
      </Select>
      {!output && <p>Select a recipe and what to use of it first.</p>}
      <Button
        disabled={!output}
        onClick={() => {
          if (child && output) onPick(child, output);
        }}
      >
        {submit}
      </Button>
    </div>
  );
}

function FoodPicker({
  foodId,
  onChange,
}: {
  foodId?: string;
  onChange: (id: string | undefined) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Food[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [known, setKnown] = useState<Food | null>(null);
  const { read, error, setError } = usePanelRequest();
  const searches = useRef(0);
  useEffect(() => {
    if (!foodId || known?.id === foodId) return;
    let active = true;
    read<Reply<"FoodDetail">>(
      "/catalog/foods/" + encodeURIComponent(foodId),
    ).then(
      (food) => {
        // A link to a merged food answers with the one it stands for now.
        if (active && food) setKnown({ name: food.name, id: foodId });
      },
      (e) => {
        if (active) setError(errorText(e));
      },
    );
    return () => {
      active = false;
    };
  }, [foodId, known?.id, read, setError]);
  async function search() {
    if (!query.trim()) return;
    const asked = ++searches.current;
    try {
      const found = await read<Reply<"FoodResults">>(
        "/catalog/search?q=" + encodeURIComponent(query),
      );
      if (!found || asked !== searches.current) return;
      setResults(found.foods);
      setTruncated(found.foods_truncated);
      setError("");
    } catch (e) {
      if (asked === searches.current) setError(errorText(e));
    }
  }
  if (foodId)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p>Household food: {known?.id === foodId ? known.name : "linked"}</p>
        <Button onClick={() => onChange(undefined)}>Remove food link</Button>
        {error && <Problem>{error}</Problem>}
      </div>
    );
  return (
    <div className="grid justify-items-start gap-2">
      {error && <Problem>{error}</Problem>}
      <Input
        label="Find household food"
        className="w-full"
        value={query}
        maxLength={300}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void search();
          }
        }}
      />
      <Button onClick={() => void search()}>Search foods</Button>
      {results && !results.length && (
        <p>No matching food. The output can stay without one.</p>
      )}
      {results && truncated && <SearchCut shown={results.length} />}
      <div className="flex flex-wrap gap-2">
        {results?.map((food) => (
          <Button
            key={food.id}
            onClick={() => {
              setKnown(food);
              setResults(null);
              setQuery("");
              onChange(food.id);
            }}
          >
            Use {food.name}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** Recipes whose current links would notice a change to this recipe's outputs. */
function useParents(recipeId: string | undefined) {
  const [titles, setTitles] = useState<string[]>([]);
  const { read, error, setError } = usePanelRequest();
  useEffect(() => {
    if (!recipeId) return;
    let active = true;
    read<{ dependent_recipes?: Array<{ title: string; current: boolean }> }>(
      "/recipes/" + recipeId + "/dependencies",
    ).then(
      (found) => {
        if (active && found)
          setTitles(
            (found.dependent_recipes ?? [])
              .filter((p) => p.current)
              .map((p) => p.title),
          );
      },
      (e) => {
        if (active) setError(errorText(e));
      },
    );
    return () => {
      active = false;
    };
  }, [recipeId, read, setError]);
  return { titles, error };
}

const ENTRY = "grid min-w-0 gap-3 rounded-lg border border-line p-3";
const PAIR = "grid items-start gap-3 md:grid-cols-2";
/** What is wrong with an amount or a unit. */
const faultOf = (words: string, wrong: boolean) => (wrong ? words : undefined);
const NO_AMOUNT = "Write a number or a fraction above zero.";
const NO_UNIT = "Write a unit, such as g.";

/** What the recipe makes for others, and the recipes it uses. Open when it has any of them. */
export function ComponentLinks({
  document: doc,
  recipeId,
  onChange,
  withActions = false,
  wrong,
}: {
  document: Document;
  recipeId?: string;
  onChange: (doc: Document) => void;
  /** The tools for the diagram are there, so a link can name the action that uses it. */
  withActions?: boolean;
  /** The entry that a save refused. */
  wrong?: string;
}) {
  const outputs = doc.outputs ?? [];
  const uses = doc.components ?? [];
  const actions = doc.engineering?.actions ?? [];
  const [picking, setPicking] = useState("");
  const [startsOpen] = useState(!!(outputs.length || uses.length));
  const { error, stateOf } = useLinkStates(uses);
  // Only an output that was already saved when editing began can have recipes relying on it.
  const [published] = useState(() =>
    outputs.some((o) => !o.id.startsWith("temp:")),
  );
  const { titles: parents, error: parentsError } = useParents(
    published ? recipeId : undefined,
  );
  function setEntries<K extends "outputs" | "components">(
    field: K,
    list: NonNullable<Document[K]>,
  ) {
    const next = { ...doc, [field]: list };
    if (!list.length) delete next[field];
    onChange(next);
  }
  const editOutput = (
    id: string,
    patch: (output: RecipeOutput) => RecipeOutput,
  ) =>
    setEntries(
      "outputs",
      outputs.map((o) => (o.id === id ? patch(o) : o)),
    );
  function editYield(id: string, field: "amount" | "unit", value: string) {
    editOutput(id, ({ yield: old, ...output }) => {
      const next = { amount: "", unit: "", ...old, [field]: value };
      return next.amount || next.unit ? { ...output, yield: next } : output;
    });
  }
  const editUse = (id: string, patch: Partial<ComponentUse>) =>
    setEntries(
      "components",
      uses.map((u) => (u.id === id ? { ...u, ...patch } : u)),
    );
  function linkTo(
    child: RecipeSummary,
    output: RecipeOutput,
    existing?: ComponentUse,
  ): ComponentUse {
    return {
      id: existing?.id ?? temp(),
      label: (child.title + " · " + output.label).slice(0, 300),
      recipe_id: child.id,
      revision_id: child.revision_id,
      output_id: output.id,
      amount: existing?.amount ?? "",
      unit: existing?.unit || output.yield?.unit || "",
      ...(existing?.action_id ? { action_id: existing.action_id } : {}),
    };
  }
  return (
    <More title="Outputs and linked recipes" open={startsOpen || undefined}>
      <p>
        An output is what one batch makes. Other recipes can use it. Leave its
        amount and unit empty if nobody knows them.
      </p>
      {!!parents.length && (
        <p>
          <strong>Linked by {parents.join(", ")}.</strong> Changing or removing
          an output asks them to review.
        </p>
      )}
      {parentsError && (
        <Problem>
          Could not check which recipes link here: {parentsError}
        </Problem>
      )}
      {outputs.map((output) => {
        const bad = wrong === output.id;
        const { yield: made } = output;
        return (
          <fieldset key={output.id} data-entry={output.id} className={ENTRY}>
            <legend className="px-1 font-bold">
              {output.label || "Output"}
            </legend>
            <Input
              label="Output label"
              maxLength={300}
              value={output.label}
              error={faultOf(NO_LABEL, bad && !output.label.trim())}
              onChange={(e) =>
                editOutput(output.id, (o) => ({ ...o, label: e.target.value }))
              }
            />
            <div className={PAIR}>
              <AmountField
                label="Yield amount"
                maxLength={32}
                aria-required={!!made?.unit}
                value={made?.amount}
                unit={made?.unit}
                error={faultOf(
                  NO_AMOUNT,
                  bad && !!made && !isAmount(made.amount),
                )}
                onEdit={(amount) => editYield(output.id, "amount", amount)}
              />
              <Input
                label="Yield unit"
                maxLength={40}
                aria-required={!!made?.amount}
                value={made?.unit ?? ""}
                error={faultOf(NO_UNIT, bad && !!made && !made.unit.trim())}
                onChange={(e) => editYield(output.id, "unit", e.target.value)}
              />
            </div>
            <FoodPicker
              foodId={output.food_id}
              onChange={(food) =>
                editOutput(output.id, ({ food_id: _, ...o }) =>
                  food ? { ...o, food_id: food } : o,
                )
              }
            />
            <Button
              className="justify-self-start"
              onClick={() =>
                setEntries(
                  "outputs",
                  outputs.filter((o) => o.id !== output.id),
                )
              }
            >
              Remove output
            </Button>
          </fieldset>
        );
      })}
      {error && <Problem>{error}</Problem>}
      {uses.map((use) => {
        const state = stateOf(use);
        const bad = wrong === use.id;
        return (
          <fieldset key={use.id} data-entry={use.id} className={ENTRY}>
            <legend className="px-1 font-bold">{use.label}</legend>
            <div className={PAIR}>
              <AmountField
                label="Required amount"
                maxLength={32}
                aria-required
                value={use.amount}
                unit={use.unit}
                error={faultOf(NO_AMOUNT, bad && !isAmount(use.amount))}
                onEdit={(amount) => editUse(use.id, { amount })}
              />
              <Input
                label="Required unit"
                maxLength={40}
                aria-required
                value={use.unit}
                error={faultOf(NO_UNIT, bad && !use.unit.trim())}
                onChange={(e) => editUse(use.id, { unit: e.target.value })}
              />
            </div>
            {(withActions || use.action_id) && (
              <Select
                label="Consuming action"
                value={use.action_id ?? ""}
                onChange={(e) =>
                  editUse(use.id, { action_id: e.target.value || undefined })
                }
              >
                <option value="">Not assigned</option>
                {actions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
                {use.action_id &&
                  !actions.some((a) => a.id === use.action_id) && (
                    <option value={use.action_id}>Missing action</option>
                  )}
              </Select>
            )}
            {state && (
              <LinkReview
                state={state}
                onAccept={(revision) =>
                  editUse(use.id, { revision_id: revision })
                }
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                aria-expanded={picking === use.id}
                onClick={() => setPicking(picking === use.id ? "" : use.id)}
              >
                {use.recipe_id
                  ? "Change linked recipe"
                  : "Choose linked recipe"}
              </Button>
              <Button
                onClick={() =>
                  setEntries(
                    "components",
                    uses.filter((u) => u.id !== use.id),
                  )
                }
              >
                Remove link
              </Button>
            </div>
            {picking === use.id && (
              <LinkPicker
                recipeId={recipeId}
                submit="Replace link"
                onPick={(child, output) => {
                  editUse(use.id, linkTo(child, output, use));
                  setPicking("");
                }}
              />
            )}
          </fieldset>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() =>
            setEntries("outputs", [...outputs, { id: temp(), label: "" }])
          }
        >
          Add output
        </Button>
        <Button
          aria-expanded={picking === "new"}
          onClick={() => setPicking(picking === "new" ? "" : "new")}
        >
          Link a saved recipe
        </Button>
      </div>
      {picking === "new" && (
        <LinkPicker
          recipeId={recipeId}
          submit="Add link"
          onPick={(child, output) => {
            setEntries("components", [...uses, linkTo(child, output)]);
            setPicking("");
          }}
        />
      )}
    </More>
  );
}
