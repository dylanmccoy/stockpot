import { Fragment, useRef, useState } from "react";
import { FoodMerge } from "./FoodMerge";
import { PastMerges, type Ending } from "./FoodMergeUndo";
import { readable } from "./readableAmount";
import { stockAction } from "./StockPanel";
import { errorText, usePanelRequest } from "./usePanelRequest";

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
  state: string;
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
  history_truncated: boolean;
};
type Detail = Food & {
  aliases: Array<{ id: string; name: string }>;
  relations: Relation[];
  recipes: Array<{ id: string; title: string }>;
  knowledge?: Knowledge;
};

const stockLine = (s: Knowledge["stock"][number]) =>
  [
    `${s.estimated ? "Approximately " : ""}${readable(s.value, s.unit)} ${s.unit}`,
    s.state,
    s.basis,
    s.stale && "Count required",
  ]
    .filter(Boolean)
    .join(" · ");

function FoodKnowledge({
  knowledge,
  open = false,
}: {
  knowledge?: Knowledge;
  open?: boolean;
}) {
  if (!knowledge) return null;
  const measure = (amount: Measure) =>
    [amount.value, amount.unit].filter(Boolean).join(" ");
  return (
    <details open={open}>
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
      <h4>Accounting unit and purchase defaults</h4>
      <ul>
        {knowledge.accounting.map((a, i) => (
          <li key={"a" + i}>
            Accounting unit · {a.unit} · {a.state} · {a.basis}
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
          <li key={"s" + i}>{stockLine(s)}</li>
        ))}
        {knowledge.history.map((h) => (
          <li key={h.id}>
            {stockAction(h.action)} · {readable(h.after_value, h.unit)} {h.unit}{" "}
            · {h.created_at}
          </li>
        ))}
      </ul>
      {knowledge.history_truncated && (
        <p>Showing the latest {knowledge.history.length} stock changes.</p>
      )}
      {!knowledge.stock.length && !knowledge.history.length && (
        <p>No stock records.</p>
      )}
    </details>
  );
}
export type FoodSearch = { foods: Food[]; foods_truncated: boolean };
export function SearchCut({ shown }: { shown: number }) {
  return (
    <p>
      Showing the closest {shown} foods. Type more of the name to find others.
    </p>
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
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [query, setQuery] = useState(initial);
  /** The text in the box now. A reply shows only if this is still what it answers. */
  const text = useRef(initial);
  const wanted = useRef("");
  const failure = useRef("");
  const [results, setResults] = useState<Food[] | null>(null);
  const [truncated, setTruncated] = useState(false);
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
  function search() {
    wanted.current = query;
    return run(async () => {
      let asked;
      do {
        asked = wanted.current;
        try {
          const found = await read<FoodSearch>(
            "/catalog/search?q=" + encodeURIComponent(asked),
          );
          if (!found) return;
          if (asked === text.current) {
            setResults(found.foods);
            setTruncated(found.foods_truncated);
          }
        } catch (e) {
          failure.current = errorText(e);
          if (asked === text.current) throw e;
        }
        // Another search was asked for while this one ran.
      } while (asked !== text.current && wanted.current === text.current);
    });
  }
  const create = () =>
    run(async () => {
      const asked = text.current;
      const food = await write<Food>("/catalog/foods", "POST", {
        name: draftName,
        form,
        category_id: category || null,
      });
      if (!food) return;
      setCreating(false);
      if (asked !== text.current) return;
      setResults([food]);
      setTruncated(false);
    });
  return (
    <section
      aria-label="Find catalog food"
      className="catalog-picker"
      onKeyDown={(e) => {
        // The picker can sit in a form that Enter would save.
        if (e.key === "Enter" && e.target instanceof HTMLInputElement)
          e.preventDefault();
      }}
    >
      <label>
        Search foods
        <input
          aria-label={named("Search foods")}
          value={query}
          onChange={(e) => {
            text.current = e.target.value;
            setQuery(e.target.value);
            setResults(null);
            if (error === failure.current) setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && query.trim())
              void search();
          }}
        />
      </label>
      <button
        type="button"
        aria-label={named("Find foods")}
        disabled={busy || !query.trim()}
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
          {truncated && <SearchCut shown={results.length} />}
          <ul>
            {results.map((food) => (
              <li key={food.id}>
                {food.name} {food.form && "(" + food.form + ")"} · {food.state}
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
                  disabled={busy}
                  onClick={() =>
                    void run(async () =>
                      setDetail(
                        await read<Detail>(
                          "/catalog/foods/" + encodeURIComponent(food.id),
                        ),
                      ),
                    )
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
            {detail.state} ·{" "}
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
            disabled={busy}
            onClick={() =>
              void run(async () =>
                setCategories(
                  (
                    await read<{ categories: Category[] }>(
                      "/catalog/categories",
                    )
                  )?.categories ?? [],
                ),
              )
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
            disabled={busy || !draftName.trim()}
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
  const { read, write, run, busy, error } = usePanelRequest();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Food[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [merged, setMerged] = useState("");
  /** The food that undoing a merge parted from the one that is open. */
  const [parted, setParted] = useState<Detail | null>(null);
  const [ending, setEnding] = useState<Ending>("undo");
  const [undos, setUndos] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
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
  async function readCategories() {
    const found = await read<{ categories: Category[] }>("/catalog/categories");
    return found?.categories ?? null;
  }
  async function open(id: string) {
    const food = await read<Detail>("/catalog/foods/" + encodeURIComponent(id));
    if (!food) return;
    setDetail(food);
    setMerged("");
    setParted(null);
    setAlias("");
    setTarget("");
    setNote("");
    setFactor("");
  }
  /** Opens the food that another was merged into. The one it was opened from is no longer listed. */
  const showMerged = (retired: string, survivor: string) =>
    void run(async () => {
      setResults((found) => found.filter((food) => food.id !== retired));
      await open(survivor);
      setMerged(survivor);
      // The button that had the focus is gone with the retired food.
      heading.current?.focus();
    });
  /** Shows both foods of a merge that ended, with the one that was kept open. */
  const showParted = (source: string, survivor: string, how: Ending) =>
    void run(async () => {
      const other = await read<Detail>(
        "/catalog/foods/" + encodeURIComponent(source),
      );
      if (!other) return;
      await open(survivor);
      setParted(other);
      setEnding(how);
      setUndos((count) => count + 1);
      // The button that had the focus is gone with the preview.
      heading.current?.focus();
    });
  const change = (suffix: string, data: object) =>
    run(async () => {
      if (!detail) return;
      const changed = await write(
        "/catalog/foods/" + encodeURIComponent(detail.id) + suffix,
        "POST",
        data,
      );
      if (changed) await open(detail.id);
    });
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
        disabled={busy || !query.trim()}
        onClick={() =>
          void run(async () => {
            const found = await read<FoodSearch>(
              "/catalog/search?q=" + encodeURIComponent(query),
            );
            setResults(found?.foods ?? []);
            setTruncated(!!found?.foods_truncated);
          })
        }
      >
        Search catalog
      </button>
      {truncated && <SearchCut shown={results.length} />}
      <ul>
        {results.map((food) => (
          <li key={food.id}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => open(food.id))}
            >
              {food.name} {food.form && "(" + food.form + ")"}
            </button>
          </li>
        ))}
      </ul>
      <FoodPicker
        initial=""
        onSelect={(food) => void run(() => open(food.id))}
      />
      {detail && (
        <section aria-label="Food detail">
          <h3 ref={heading} tabIndex={-1}>
            {detail.name} {detail.form && "(" + detail.form + ")"}
          </h3>
          {merged === detail.id && (
            <p role="status">
              The foods were merged into this one. Its stock is below.
            </p>
          )}
          {parted && (
            <section aria-label={"Foods after the " + ending}>
              <p role="status">
                The merge was {ending === "split" ? "split" : "undone"}. These
                are two foods again.
              </p>
              {[parted, detail].map((food) => (
                <section key={food.id} aria-label={food.name}>
                  <h4>{foodLabel(food)}</h4>
                  <ul>
                    {food.knowledge?.stock.map((s, i) => (
                      <li key={i}>{stockLine(s)}</li>
                    ))}
                  </ul>
                  {!food.knowledge?.stock.length && <p>No stock.</p>}
                </section>
              ))}
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => open(parted.id))}
              >
                Open {foodLabel(parted)}
              </button>
            </section>
          )}
          <p>Status · {detail.state}</p>
          {detail.state === "draft" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void change("/approve", {})}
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
            disabled={busy || !alias.trim()}
            onClick={() => void change("/aliases", { name: alias })}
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
            disabled={busy || !target || !note.trim()}
            onClick={() =>
              void change("/relations", {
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
              })
            }
          >
            Approve relationship
          </button>
          <FoodKnowledge
            knowledge={detail.knowledge}
            open={merged === detail.id}
          />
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
          <Fragment key={detail.id + " " + undos}>
            <FoodMerge
              food={detail}
              onMerged={(survivor) => showMerged(detail.id, survivor)}
            />
            <PastMerges food={detail} onUndone={showParted} />
          </Fragment>
        </section>
      )}
      <h3>Household categories</h3>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async () => setCategories(await readCategories()))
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
        disabled={busy || !categoryName.trim()}
        onClick={() =>
          void run(async () => {
            const created = await write("/catalog/categories", "POST", {
              name: categoryName,
            });
            if (!created) return;
            setCategoryName("");
            setCategories(await readCategories());
          })
        }
      >
        Create category
      </button>
      <h3>Needs attention</h3>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void run(async () =>
            setAttention(
              (await read<{ recipes: Attention[] }>("/catalog/attention"))
                ?.recipes ?? null,
            ),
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
