import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { AmountBox } from "./AmountBox";
import { typedAmount } from "./readableAmount";
import {
  type ComponentUse,
  type Document,
  type RecipeSummary,
  type RecipeOutput,
} from "./api";
import { SearchCut, type FoodSearch } from "./Catalog";
import { errorText, usePanelRequest } from "./usePanelRequest";
import "./ComponentLinks.css";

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
type Food = { id: string; name: string; form: string };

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
function useLinkStates(uses: ComponentUse[]) {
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
    read<{ links: LinkState[] }>("/components/review", {
      components: asked,
    }).then(
      (reviewed) => {
        if (!active || !reviewed) return;
        setAnswer({ asked, states: reviewed.links });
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
    <section aria-label={name}>
      <h5>{name}</h5>
      <p>
        Revision {snapshot.number} · {snapshot.title}
      </p>
      <p>
        {snapshot.output
          ? snapshot.output.label + " — " + yieldText(snapshot.output)
          : "Output removed"}
      </p>
      <ul>
        {snapshot.ingredients.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>
      <ol>
        {snapshot.steps.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ol>
    </section>
  );
}

function LinkReview({
  state,
  onAccept,
}: {
  state: LinkState;
  onAccept?: (revision: string) => void;
}) {
  const { reviewed, current } = state;
  const changed = state.flags.includes("changed");
  return (
    <>
      <ul>
        {state.flags.map((f) => (
          <li key={f}>
            <strong>{FLAGS[f]}</strong>
          </li>
        ))}
      </ul>
      {reviewed &&
        current &&
        (changed ? (
          <div className="component-revisions">
            <RevisionView name="Last reviewed revision" snapshot={reviewed} />
            <RevisionView name="Current revision" snapshot={current} />
          </div>
        ) : (
          <details>
            <summary>Linked method</summary>
            <RevisionView name="Current revision" snapshot={current} />
          </details>
        ))}
      {onAccept && changed && current?.output && (
        <button type="button" onClick={() => onAccept(current.revision_id)}>
          Use current revision
        </button>
      )}
    </>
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
    <div>
      {error && <p role="alert">{error}</p>}
      {recipes && !offered.length && (
        <p>Give another saved recipe an output before linking it.</p>
      )}
      <label>
        Recipe to link{" "}
        <select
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
        </select>
      </label>
      <label>
        Output to use{" "}
        <select value={outputId} onChange={(e) => setOutputId(e.target.value)}>
          <option value="">Select output</option>
          {child?.outputs.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label} — {yieldText(o)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={!output}
        onClick={() => {
          if (child && output) onPick(child, output);
        }}
      >
        {submit}
      </button>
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
    read<Food>("/catalog/foods/" + encodeURIComponent(foodId)).then(
      (food) => {
        // A link to a merged food answers with the one it stands for now.
        if (active && food) setKnown({ ...food, id: foodId });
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
      const found = await read<FoodSearch>(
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
      <p>
        Household food: {known?.id === foodId ? known.name : "linked"}{" "}
        <button type="button" onClick={() => onChange(undefined)}>
          Remove food link
        </button>
      </p>
    );
  return (
    <div>
      {error && <p role="alert">{error}</p>}
      <label>
        Find household food{" "}
        <input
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
      </label>
      <button
        type="button"
        disabled={!query.trim()}
        onClick={() => void search()}
      >
        Search foods
      </button>
      {results && !results.length && (
        <p>No matching food. The output can stay without one.</p>
      )}
      {results && truncated && <SearchCut shown={results.length} />}
      {results?.map((food) => (
        <button
          type="button"
          key={food.id}
          onClick={() => {
            setKnown(food);
            setResults(null);
            setQuery("");
            onChange(food.id);
          }}
        >
          Use {food.name}
        </button>
      ))}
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

export function ComponentLinks({
  document: doc,
  recipeId,
  onChange,
  promote,
}: {
  document: Document;
  recipeId?: string;
  onChange: (doc: Document) => void;
  /** The other way to get a linked recipe, offered beside linking a saved one. */
  promote?: ReactNode;
}) {
  const outputs = doc.outputs ?? [];
  const uses = doc.components ?? [];
  const actions = doc.engineering?.actions ?? [];
  const [picking, setPicking] = useState("");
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
    <fieldset>
      <legend>Outputs and linked recipes</legend>
      <p>
        An output is what one batch makes. Leave both yield fields blank if the
        amount is unknown.
      </p>
      {!!parents.length && (
        <p>
          <strong>Linked by {parents.join(", ")}.</strong> Changing or removing
          an output asks them to review.
        </p>
      )}
      {parentsError && (
        <p role="alert">
          Could not check which recipes link here: {parentsError}
        </p>
      )}
      {outputs.map((output) => (
        <fieldset key={output.id}>
          <legend>{output.label || "Output"}</legend>
          <label>
            Output label{" "}
            <input
              required
              maxLength={300}
              value={output.label}
              onChange={(e) =>
                editOutput(output.id, (o) => ({ ...o, label: e.target.value }))
              }
            />
          </label>
          <label>
            Yield amount{" "}
            <AmountInput
              required={!!output.yield?.unit}
              value={output.yield?.amount}
              unit={output.yield?.unit}
              onEdit={(amount) => editYield(output.id, "amount", amount)}
            />
          </label>
          <label>
            Yield unit{" "}
            <input
              maxLength={40}
              required={!!output.yield?.amount}
              value={output.yield?.unit ?? ""}
              onChange={(e) => editYield(output.id, "unit", e.target.value)}
            />
          </label>
          <FoodPicker
            foodId={output.food_id}
            onChange={(food) =>
              editOutput(output.id, ({ food_id: _, ...o }) =>
                food ? { ...o, food_id: food } : o,
              )
            }
          />
          <button
            type="button"
            onClick={() =>
              setEntries(
                "outputs",
                outputs.filter((o) => o.id !== output.id),
              )
            }
          >
            Remove output
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        onClick={() =>
          setEntries("outputs", [...outputs, { id: temp(), label: "" }])
        }
      >
        Add output
      </button>
      {error && <p role="alert">{error}</p>}
      {uses.map((use) => {
        const state = stateOf(use);
        return (
          <fieldset key={use.id}>
            <legend>{use.label}</legend>
            <label>
              Required amount{" "}
              <AmountInput
                required
                value={use.amount}
                unit={use.unit}
                onEdit={(amount) => editUse(use.id, { amount })}
              />
            </label>
            <label>
              Required unit{" "}
              <input
                required
                maxLength={40}
                value={use.unit}
                onChange={(e) => editUse(use.id, { unit: e.target.value })}
              />
            </label>
            <label>
              Consuming action{" "}
              <select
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
              </select>
            </label>
            {state && (
              <LinkReview
                state={state}
                onAccept={(revision) =>
                  editUse(use.id, { revision_id: revision })
                }
              />
            )}
            <button
              type="button"
              onClick={() => setPicking(picking === use.id ? "" : use.id)}
            >
              {use.recipe_id ? "Change linked recipe" : "Choose linked recipe"}
            </button>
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
            <button
              type="button"
              onClick={() =>
                setEntries(
                  "components",
                  uses.filter((u) => u.id !== use.id),
                )
              }
            >
              Remove link
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        onClick={() => setPicking(picking === "new" ? "" : "new")}
      >
        Link a saved recipe
      </button>
      {promote}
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
    </fieldset>
  );
}

export function ComponentSummary({
  document: doc,
  planNote,
  yieldNote,
  onOpen,
}: {
  document: Document;
  /** What the cook's plan makes of a link's amount. */
  planNote?: (use: ComponentUse) => ReactNode;
  /** What the cook's plan makes of an output's yield. */
  yieldNote?: (output: RecipeOutput) => ReactNode;
  onOpen: (id: string) => void;
}) {
  const outputs = doc.outputs ?? [];
  const uses = doc.components ?? [];
  const { error, stateOf } = useLinkStates(uses);
  if (!outputs.length && !uses.length) return null;
  return (
    <section aria-label="Outputs and linked recipes">
      <h3>Outputs and linked recipes</h3>
      {error && <p role="alert">{error}</p>}
      <ul>
        {outputs.map((o) => (
          <li key={o.id}>
            {o.label} — {yieldText(o)}
            {yieldNote?.(o)}
          </li>
        ))}
      </ul>
      {uses.map((use) => {
        const state = stateOf(use);
        const action = doc.engineering?.actions.find(
          (a) => a.id === use.action_id,
        );
        return (
          <div key={use.id}>
            <p>
              {typedAmount(use.amount, use.unit)} {use.unit} of {use.label}
              {planNote?.(use)}
            </p>
            {action && <p>Used by {action.label}</p>}
            {state && <LinkReview state={state} />}
            {state?.current && (
              <button type="button" onClick={() => onOpen(use.recipe_id!)}>
                Open {state.current.title}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
