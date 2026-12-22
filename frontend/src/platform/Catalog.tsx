import { useRef, useState } from "react";
import { request } from "./api";
import { readable } from "./readableAmount";

type Relation = {
  id: string;
  source_id: string;
  target_id: string;
  kind: "satisfies" | "substitute";
  note: string;
  quantity_factor: string | null;
  requested_unit?: string | null;
  substitute_unit?: string | null;
  source_name?: string;
  target_name?: string;
  target_form?: string;
};
export type Food = {
  id: string;
  name: string;
  form: string;
  status: string;
  category_id: string | null;
  household_id: string | null;
  relationship?: Relation;
  relationships?: Relation[];
  selection_evidence?: {
    suggestion: string | null;
    alternatives: string[] | null;
  };
};
type Category = { id: string; name: string };
type Measure = { value?: string | null; unit?: string | null };
type Knowledge = {
  evidence: Array<{
    id: string;
    from_amount: Measure;
    to_amount: Measure;
    source: string;
    certainty: string;
    context: string;
    basis: string;
  }>;
  accounting: Array<{ state: string; basis: string; unit: string }>;
  purchase_defaults: Array<{
    state: string;
    basis: string;
    unit: string;
    size: string;
  }>;
  stock: Array<{
    state: string;
    basis: string;
    unit: string;
    value: string;
    estimated: number;
    stale: number;
  }>;
  history: Array<{
    id: string;
    action: string;
    unit: string;
    after_value: string;
    created_at: string;
  }>;
};
type Detail = Food & {
  aliases: Array<{ id: string; name: string }>;
  relations: Relation[];
  recipes: Array<{ id: string; title: string }>;
  knowledge?: Knowledge;
};

function FoodKnowledge({ knowledge }: { knowledge?: Knowledge }) {
  if (!knowledge) return null;
  const measure = (amount: Measure) =>
    [amount.value, amount.unit].filter(Boolean).join(" ");
  return (
    <details>
      <summary>Measurements, calculations and defaults</summary>
      <h4>Measurement evidence</h4>
      {!knowledge.evidence.length && <p>No recorded evidence.</p>}
      <ul>
        {knowledge.evidence.map((e) => (
          <li key={e.id}>
            {measure(e.from_amount)} = {measure(e.to_amount)} · {e.certainty}
            {" · "}
            {e.source} · {e.basis} · {e.context}
          </li>
        ))}
      </ul>
      <h4>Display and purchase defaults</h4>
      <ul>
        {knowledge.accounting.map((a, i) => (
          <li key={"a" + i}>
            Display · {a.unit} · {a.state} · {a.basis}
          </li>
        ))}
        {knowledge.purchase_defaults.map((p, i) => (
          <li key={"p" + i}>
            Package · {readable(p.size, p.unit)} {p.unit} · {p.state} ·{" "}
            {p.basis}
          </li>
        ))}
      </ul>
      {!knowledge.accounting.length && !knowledge.purchase_defaults.length && (
        <p>No saved defaults.</p>
      )}
      <h4>Stock and history</h4>
      <ul>
        {knowledge.stock.map((s, i) => (
          <li key={"s" + i}>
            {s.estimated ? "Approximately " : ""}
            {readable(s.value, s.unit)} {s.unit} · {s.state} · {s.basis}
            {s.stale ? " · Count required" : ""}
          </li>
        ))}
        {knowledge.history.map((h) => (
          <li key={h.id}>
            {h.action} · {readable(h.after_value, h.unit)} {h.unit} ·{" "}
            {h.created_at}
          </li>
        ))}
      </ul>
      {!knowledge.stock.length && !knowledge.history.length && (
        <p>No stock records.</p>
      )}
    </details>
  );
}
type Attention = {
  id: string;
  title: string;
  lines: Array<{ id: string; text: string }>;
};
function targetLabel(relation: Relation) {
  return (
    (relation.target_name ?? "requested food") +
    (relation.target_form ? " (" + relation.target_form + ")" : "")
  );
}
function foodLabel(food: Food) {
  return food.name + (food.form ? " " + food.form : "");
}
function useOperationKeys() {
  const keys = useRef(new Map<string, string>());
  return (payload: unknown) => {
    const signature = JSON.stringify(payload);
    if (!keys.current.has(signature))
      keys.current.set(signature, crypto.randomUUID());
    return keys.current.get(signature)!;
  };
}

/** `subject` is added to the control names, for a picker that serves one line of many. */
export function FoodPicker({
  initial,
  subject,
  onSelect,
}: {
  initial: string;
  subject?: string;
  onSelect: (food: Food) => void;
}) {
  const named = (control: string) =>
    subject ? control + " for " + subject : undefined;
  const operation = useOperationKeys();
  const [query, setQuery] = useState(initial);
  const [results, setResults] = useState<Food[] | null>(null);
  const [error, setError] = useState("");
  const [draftName, setDraftName] = useState("");
  const [form, setForm] = useState("");
  const [creating, setCreating] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategory] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  function select(food: Food, relationship?: Relation) {
    onSelect({
      ...food,
      relationship,
      selection_evidence: {
        suggestion: results?.[0]?.id ?? null,
        alternatives: results?.slice(1).map((item) => item.id) ?? null,
      },
    });
  }
  async function search() {
    setError("");
    try {
      setResults(
        await request<Food[]>("/catalog/search?q=" + encodeURIComponent(query)),
      );
    } catch (e) {
      setError(String(e));
    }
  }
  async function create() {
    setError("");
    try {
      const food = await request<Food>("/catalog/foods", "POST", {
        operation_id: operation(["food", draftName, form, category]),
        name: draftName,
        form,
        category_id: category || null,
      });
      setCreating(false);
      setResults([food]);
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <section aria-label="Find catalog food" className="catalog-picker">
      <label>
        Search foods
        <input
          aria-label={named("Search foods")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setResults(null);
          }}
        />
      </label>
      <button
        type="button"
        aria-label={named("Find foods")}
        disabled={!query.trim()}
        onClick={() => void search()}
      >
        Find foods
      </button>
      {error && <p role="alert">{error}</p>}
      {results && (
        <>
          <p role="status">
            {results.length
              ? "Choose a matching food explicitly."
              : "No match. Keep this ingredient unresolved or create a draft."}
          </p>
          <ul>
            {results.map((food) => (
              <li key={food.id}>
                {food.name} {food.form && "(" + food.form + ")"} · {food.status}
                {!food.relationships?.length && (
                  <button type="button" onClick={() => select(food)}>
                    Select {foodLabel(food)}
                  </button>
                )}
                {food.relationships
                  ?.filter((r) => r.kind === "satisfies")
                  .map((r) => (
                    <div key={r.id}>
                      <p>
                        Satisfies {targetLabel(r)}. {r.note}
                      </p>
                      <button type="button" onClick={() => select(food, r)}>
                        Select {foodLabel(food)} for {targetLabel(r)}
                      </button>
                    </div>
                  ))}
                {food.relationships
                  ?.filter((r) => r.kind === "substitute")
                  .map((r) => (
                    <div key={r.id}>
                      <p>
                        Possible substitution for {targetLabel(r)}.{" "}
                        {r.quantity_factor} {r.substitute_unit} per{" "}
                        {r.requested_unit}. {r.note}
                      </p>
                      <button type="button" onClick={() => select(food, r)}>
                        Substitute {foodLabel(food)} for {targetLabel(r)}
                      </button>
                    </div>
                  ))}
                <button
                  type="button"
                  aria-label={
                    "Details for " +
                    food.name +
                    (food.form ? " " + food.form : "")
                  }
                  onClick={() =>
                    void (async () => {
                      try {
                        setDetail(
                          await request<Detail>(
                            "/catalog/foods/" + encodeURIComponent(food.id),
                          ),
                        );
                      } catch (e) {
                        setError(String(e));
                      }
                    })()
                  }
                >
                  Details for {food.name}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {detail && (
        <section aria-label="Selected food details">
          <h4>
            {detail.name} {detail.form && "(" + detail.form + ")"}
          </h4>
          <p>
            {detail.status} ·{" "}
            {detail.aliases.map((a) => a.name).join(", ") || "No aliases"}
          </p>
          <ul>
            {detail.relations.map((r) => (
              <li key={r.id}>
                {r.source_name} → {r.target_name} · {r.kind} · {r.note}
              </li>
            ))}
          </ul>
          <FoodKnowledge knowledge={detail.knowledge} />
          <button
            type="button"
            aria-label={named("Close details")}
            onClick={() => setDetail(null)}
          >
            Close details
          </button>
        </section>
      )}
      {!creating && (
        <button
          type="button"
          aria-label={named("Create draft food")}
          onClick={() => {
            setDraftName(query);
            setCreating(true);
          }}
        >
          Create draft food
        </button>
      )}
      {creating && (
        <fieldset>
          <legend>New household draft</legend>
          <label>
            Name
            <input
              aria-label={named("Name")}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
          </label>
          <label>
            Form
            <input
              aria-label={named("Form")}
              value={form}
              onChange={(e) => setForm(e.target.value)}
            />
          </label>
          <button
            type="button"
            aria-label={named("Load categories")}
            onClick={() =>
              void (async () => {
                try {
                  setCategories(
                    await request<Category[]>("/catalog/categories"),
                  );
                } catch (e) {
                  setError(String(e));
                }
              })()
            }
          >
            Load categories
          </button>
          {categories.length > 0 && (
            <label>
              Category
              <select
                aria-label={named("Category")}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">Uncategorized</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            aria-label={named("Save draft food")}
            disabled={!draftName.trim()}
            onClick={() => void create()}
          >
            Save draft food
          </button>
          <button
            type="button"
            aria-label={named("Cancel draft")}
            onClick={() => setCreating(false)}
          >
            Cancel draft
          </button>
        </fieldset>
      )}
    </section>
  );
}

export function CatalogPanel({
  onClose,
  onRecipe,
}: {
  onClose: () => void;
  onRecipe: (id: string) => void;
}) {
  const operation = useOperationKeys();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Food[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [attention, setAttention] = useState<Attention[] | null>(null);
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [categoryName, setCategoryName] = useState("");
  const [alias, setAlias] = useState("");
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState<"satisfies" | "substitute">("satisfies");
  const [factor, setFactor] = useState("");
  const [requestedUnit, setRequestedUnit] = useState("");
  const [substituteUnit, setSubstituteUnit] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  async function perform(action: () => Promise<void>) {
    setError("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    }
  }
  async function open(id: string) {
    setDetail(
      await request<Detail>("/catalog/foods/" + encodeURIComponent(id)),
    );
    setAlias("");
    setTarget("");
    setNote("");
    setFactor("");
  }
  async function change(suffix: string, data: object) {
    if (!detail) return;
    await request(
      "/catalog/foods/" + encodeURIComponent(detail.id) + suffix,
      "POST",
      { operation_id: operation([detail.id, suffix, data]), ...data },
    );
    await open(detail.id);
  }
  return (
    <section aria-label="Household food catalog">
      <h2>Food catalog</h2>
      <button type="button" onClick={onClose}>
        Back to library
      </button>
      {error && <p role="alert">{error}</p>}
      <label>
        Food name
        <input value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <button
        type="button"
        disabled={!query.trim()}
        onClick={() =>
          void perform(async () =>
            setResults(
              await request<Food[]>(
                "/catalog/search?q=" + encodeURIComponent(query),
              ),
            ),
          )
        }
      >
        Search catalog
      </button>
      <ul>
        {results.map((food) => (
          <li key={food.id}>
            <button
              type="button"
              onClick={() => void perform(() => open(food.id))}
            >
              {food.name} {food.form && "(" + food.form + ")"}
            </button>
          </li>
        ))}
      </ul>
      <FoodPicker
        initial=""
        onSelect={(food) => void perform(() => open(food.id))}
      />
      {detail && (
        <section aria-label="Food detail">
          <h3>
            {detail.name} {detail.form && "(" + detail.form + ")"}
          </h3>
          <p>Status · {detail.status}</p>
          {detail.status === "draft" && (
            <button
              type="button"
              onClick={() => void perform(() => change("/approve", {}))}
            >
              Approve food
            </button>
          )}
          <h4>Approved aliases</h4>
          <ul>
            {detail.aliases.map((a) => (
              <li key={a.id}>{a.name}</li>
            ))}
          </ul>
          <label>
            Alias
            <input value={alias} onChange={(e) => setAlias(e.target.value)} />
          </label>
          <button
            type="button"
            disabled={!alias.trim()}
            onClick={() =>
              void perform(() => change("/aliases", { name: alias }))
            }
          >
            Approve alias
          </button>
          <h4>Relationships</h4>
          <ul>
            {detail.relations.map((r) => (
              <li key={r.id}>
                {r.source_name} → {r.target_name} · {r.kind}{" "}
                {r.quantity_factor && "× " + r.quantity_factor} · {r.note}
              </li>
            ))}
          </ul>
          <label>
            Target food ID
            <input value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <FoodPicker initial="" onSelect={(food) => setTarget(food.id)} />
          <label>
            Relationship
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as typeof kind)}
            >
              <option value="satisfies">This food satisfies target</option>
              <option value="substitute">
                This food may substitute for target
              </option>
            </select>
          </label>
          {kind === "substitute" && (
            <label>
              Quantity factor
              <input
                value={factor}
                onChange={(e) => setFactor(e.target.value)}
              />
            </label>
          )}
          {kind === "substitute" && (
            <>
              <label>
                Requested unit
                <input
                  value={requestedUnit}
                  onChange={(e) => setRequestedUnit(e.target.value)}
                />
              </label>
              <label>
                Substitute unit
                <input
                  value={substituteUnit}
                  onChange={(e) => setSubstituteUnit(e.target.value)}
                />
              </label>
            </>
          )}
          <label>
            Reason
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button
            type="button"
            disabled={!target || !note.trim()}
            onClick={() =>
              void perform(() =>
                change("/relations", {
                  target_id: target,
                  kind,
                  note,
                  ...(kind === "substitute"
                    ? {
                        quantity_factor: factor,
                        requested_unit: requestedUnit,
                        substitute_unit: substituteUnit,
                      }
                    : {}),
                }),
              )
            }
          >
            Approve relationship
          </button>
          <FoodKnowledge knowledge={detail.knowledge} />
          <h4>Recipes using this food</h4>
          <ul>
            {detail.recipes.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => onRecipe(r.id)}>
                  {r.title}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <h3>Household categories</h3>
      <button
        type="button"
        onClick={() =>
          void perform(async () =>
            setCategories(await request<Category[]>("/catalog/categories")),
          )
        }
      >
        Show categories
      </button>
      {categories && (
        <ul>
          {categories.map((c) => (
            <li key={c.id}>{c.name}</li>
          ))}
        </ul>
      )}
      <label>
        New category
        <input
          value={categoryName}
          onChange={(e) => setCategoryName(e.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={!categoryName.trim()}
        onClick={() =>
          void perform(async () => {
            await request("/catalog/categories", "POST", {
              operation_id: operation(["category", categoryName]),
              name: categoryName,
            });
            setCategoryName("");
            setCategories(await request<Category[]>("/catalog/categories"));
          })
        }
      >
        Create category
      </button>
      <h3>Needs attention</h3>
      <button
        type="button"
        onClick={() =>
          void perform(async () =>
            setAttention(await request<Attention[]>("/catalog/attention")),
          )
        }
      >
        Show unresolved foods
      </button>
      {attention && (
        <ul>
          {attention.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onRecipe(r.id)}>
                {r.title}
              </button>
              <ul>
                {r.lines.map((l) => (
                  <li key={l.id}>{l.text}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
