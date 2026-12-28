import { useEffect, useRef, useState } from "react";
import { stateWords } from "./foodState";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Input, Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem } from "./parts/Section";
import { Tag } from "./parts/Tag";
import { readable } from "./readableAmount";
import { recorded, stockAction } from "./stockLevels";
import { NEEDS_COUNT, type StockedFood } from "./stock/words";
import { errorText, usePanelRequest } from "./usePanelRequest";

export type Relation = {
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
export type Category = { id: string; name: string };
type Measure = { value?: string | null; unit?: string | null };
export type Knowledge = {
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
    after_said: boolean;
    created_at: string;
  }>;
  history_truncated: boolean;
};
export type Detail = Food & {
  aliases: Array<{ id: string; name: string }>;
  relations: Relation[];
  recipes: Array<{ id: string; title: string }>;
  /** How the household tracks it. */
  mode?: StockedFood["mode"];
  knowledge?: Knowledge;
  /** The food that was asked for, if it was merged into this one. */
  merged_from?: { id: string; name: string } | null;
};

export const stockLine = (s: Knowledge["stock"][number]) =>
  joined(
    // A 0 that waits for a count says nothing about what is there.
    !(s.stale && s.value === "0") &&
      `${s.estimated ? "Approximately " : ""}${recorded(s.value, s.unit)}`,
    stateWords(s.state),
    s.basis,
    !!s.stale && NEEDS_COUNT,
  );
const joined = (...words: Array<string | false | null | undefined>) =>
  words.filter(Boolean).join(" · ");
const measure = ({ value, unit }: Measure) =>
  [value, unit].filter(Boolean).join(" ");

/** What a stock change was. The rest is named after what the cook did. */
const CHANGES: Record<string, string> = {
  add: "Added",
  remove: "Taken",
  recalibrate: "Counted",
  reverse: "Undid a change",
  mode: "Tracked in another way",
  split: "Divided by a split",
};
export const changeWord = (action: string) =>
  CHANGES[action] ?? stockAction(action);

/** What of a food a household counts in a unit of its own. */
const BASES: Record<string, string> = {
  purchase: "as bought",
  consumption: "as used",
  usable: "the part that can be used",
};

/** What was measured and saved for a food, and how its stock came about. */
export function FoodKnowledge({ knowledge }: { knowledge?: Knowledge }) {
  if (!knowledge) return null;
  const { evidence, accounting, purchase_defaults, history } = knowledge;
  return (
    <More title="Measurements, package sizes and history" className="w-full">
      <h4 className="font-bold">Measurements</h4>
      {!evidence.length && <p>None yet.</p>}
      <ul className="grid gap-1 empty:hidden">
        {evidence.map((e) => (
          <li key={e.id}>
            {joined(
              measure(e.from_amount) + " = " + measure(e.to_amount),
              e.certainty,
              e.source,
              e.basis,
              e.context,
            )}
          </li>
        ))}
      </ul>
      <h4 className="font-bold">Units and package sizes</h4>
      {!accounting.length && !purchase_defaults.length && <p>None saved.</p>}
      <ul className="grid gap-1 empty:hidden">
        {accounting.map((a, i) => (
          <li key={"a" + i}>
            {joined(
              "Counted in " + a.unit,
              stateWords(a.state),
              BASES[a.basis] ?? a.basis,
            )}
          </li>
        ))}
        {purchase_defaults.map((p, i) => (
          <li key={"p" + i}>
            {joined(
              "Package",
              readable(p.size, p.unit) + " " + p.unit,
              stateWords(p.state),
              p.basis,
            )}
          </li>
        ))}
      </ul>
      <h4 className="font-bold">Stock history</h4>
      {!history.length && <p>No changes yet.</p>}
      <ul className="grid gap-1 empty:hidden">
        {history.map((h) => (
          <li key={h.id}>
            {joined(
              changeWord(h.action),
              h.after_said
                ? "now " + recorded(h.after_value, h.unit)
                : NEEDS_COUNT.toLowerCase(),
              new Date(h.created_at).toLocaleString(),
            )}
          </li>
        ))}
      </ul>
      {knowledge.history_truncated && (
        <p>Showing the latest {history.length} stock changes.</p>
      )}
    </More>
  );
}

/** One relationship in words. */
export const relationText = (r: Relation) =>
  joined(
    r.kind === "satisfies"
      ? `${r.source_name} counts as ${r.target_name}`
      : `${r.source_name} can replace ${r.target_name}`,
    r.quantity_factor &&
      (r.substitute_unit && r.requested_unit
        ? `${r.quantity_factor} ${r.substitute_unit} per ${r.requested_unit}`
        : "× " + r.quantity_factor),
    r.note,
  );

const STATES: Record<string, string> = {
  draft: "Draft",
  approved: "Approved",
  curated: "Starter food",
};
/** Where the food comes from: the app's own list, or the household's. */
export const FoodState = ({ state }: { state: string }) => (
  <Tag strong={state === "draft"}>{STATES[state] ?? state}</Tag>
);

export type FoodSearch = { foods: Food[]; foods_truncated: boolean };
export function SearchCut({ shown }: { shown: number }) {
  return (
    <p>
      Showing the closest {shown} foods. Type more of the name to find others.
    </p>
  );
}
function targetLabel(relation: Relation) {
  return (
    (relation.target_name ?? "requested food") +
    (relation.target_form ? " (" + relation.target_form + ")" : "")
  );
}
function foodLabel(food: Food) {
  return food.name + (food.form ? " " + food.form : "");
}
/** Its name and form, as a heading or a link says it. */
export const foodTitle = ({ name, form }: { name: string; form?: string }) =>
  name + (form ? " (" + form + ")" : "");
/** `subject` is added to the control names, for a picker that serves one line of many. */
export function FoodPicker({
  initial,
  subject,
  atOnce = false,
  plain = false,
  onSelect,
}: {
  initial: string;
  subject?: string;
  /** Search for `initial` when it opens. */
  atOnce?: boolean;
  /** Only picks a food that is there, with one press. */
  plain?: boolean;
  onSelect: (food: Food) => void;
}) {
  const named = (control: string) =>
    subject ? control + " for " + subject : undefined;
  const { read, run, busy, error, setError } = usePanelRequest();
  const [query, setQuery] = useState(initial);
  /** The text in the box now. A reply shows only if this is still what it answers. */
  const text = useRef(initial);
  const wanted = useRef("");
  const failure = useRef("");
  const [results, setResults] = useState<Food[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [creating, setCreating] = useState(false);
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
  const opening = useRef(atOnce && initial.trim() ? search : null);
  useEffect(() => {
    void opening.current?.();
    opening.current = null;
  }, []);
  return (
    <section
      data-ui
      aria-label="Find catalog food"
      className="grid gap-3"
      onKeyDown={(e) => {
        // The picker can sit in a form that Enter would save.
        if (e.key === "Enter" && e.target instanceof HTMLInputElement)
          e.preventDefault();
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <Input
          label="Search foods"
          className="min-w-[min(100%,10rem)] flex-1"
          aria-label={named("Search foods")}
          autoComplete="off"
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
        <Button
          aria-label={named("Find foods")}
          disabled={busy || !query.trim()}
          // It must not lose the focus while it searches.
          focusableWhenDisabled={busy}
          onClick={() => void search()}
        >
          Find foods
        </Button>
      </div>
      {error && <Problem>{error}</Problem>}
      {results && (
        <>
          <p role="status">
            {plain
              ? results.length
                ? "Press a food to pick it."
                : "No food has a name like that."
              : results.length
                ? "Choose a matching food explicitly."
                : "No match. Keep this ingredient unresolved or create a draft."}
          </p>
          {truncated && <SearchCut shown={results.length} />}
          <ul className="grid gap-2">
            {results.map((food) => (
              <li key={food.id}>
                {plain ? (
                  <Button onClick={() => select(food)}>
                    {foodTitle(food)}
                  </Button>
                ) : (
                  <Found
                    food={food}
                    busy={busy}
                    onSelect={select}
                    onDetails={() =>
                      void run(async () =>
                        setDetail(
                          await read<Detail>(
                            "/catalog/foods/" + encodeURIComponent(food.id),
                          ),
                        ),
                      )
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {detail && (
        <section aria-label="Selected food details">
          <Card tone="notice" className="grid gap-3 p-4">
            <h4 className="font-bold">{foodTitle(detail)}</h4>
            <FoodState state={detail.state} />
            <p>
              {detail.aliases.length
                ? "Also called " + detail.aliases.map((a) => a.name).join(", ")
                : "No other names"}
            </p>
            {!!detail.relations.length && (
              <ul className="grid gap-1">
                {detail.relations.map((r) => (
                  <li key={r.id}>{relationText(r)}</li>
                ))}
              </ul>
            )}
            {!!detail.knowledge?.stock.length && (
              <p>
                In stock: {detail.knowledge.stock.map(stockLine).join(", ")}
              </p>
            )}
            <FoodKnowledge knowledge={detail.knowledge} />
            <Button
              className="justify-self-start"
              aria-label={named("Close details")}
              onClick={() => setDetail(null)}
            >
              Close details
            </Button>
          </Card>
        </section>
      )}
      {plain ? null : creating ? (
        <DraftFood
          initial={query}
          named={named}
          onCancel={() => setCreating(false)}
          onCreated={(food) => {
            setCreating(false);
            setResults([food]);
            setTruncated(false);
          }}
        />
      ) : (
        <Button
          className="justify-self-start"
          aria-label={named("Create draft food")}
          onClick={() => setCreating(true)}
        >
          Create draft food
        </Button>
      )}
    </section>
  );
}

/** One food that was found, with a press for each way to use it. */
function Found({
  food,
  busy,
  onSelect,
  onDetails,
}: {
  food: Food;
  busy: boolean;
  onSelect: (food: Food, relationship?: Relation) => void;
  onDetails: () => void;
}) {
  const label = foodLabel(food);
  const of = (kind: Relation["kind"]) =>
    (food.relationships ?? []).filter((r) => r.kind === kind);
  return (
    <Card className="grid justify-items-start gap-2 p-3">
      <p className="flex flex-wrap items-center gap-2">
        <b className="font-bold">{foodTitle(food)}</b>
        {food.state && <FoodState state={food.state} />}
      </p>
      {of("satisfies").map((r) => (
        <div key={r.id} className="grid justify-items-start gap-2">
          <p>
            Satisfies {targetLabel(r)}. {r.note}
          </p>
          <Button onClick={() => onSelect(food, r)}>
            Select {label} for {targetLabel(r)}
          </Button>
        </div>
      ))}
      {of("substitute").map((r) => (
        <div key={r.id} className="grid justify-items-start gap-2">
          <p>
            Possible substitution for {targetLabel(r)}. {r.quantity_factor}{" "}
            {r.substitute_unit} per {r.requested_unit}. {r.note}
          </p>
          <Button onClick={() => onSelect(food, r)}>
            Substitute {label} for {targetLabel(r)}
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {!food.relationships?.length && (
          <Button onClick={() => onSelect(food)}>Select {label}</Button>
        )}
        <Button
          look="bare"
          aria-label={"Details for " + label}
          disabled={busy}
          focusableWhenDisabled={busy}
          onClick={onDetails}
        >
          Details
        </Button>
      </div>
    </Card>
  );
}

/** Creates a food of the household. It stays a draft until someone approves it. */
export function DraftFood({
  initial = "",
  named = () => undefined,
  onCreated,
  onCancel,
}: {
  initial?: string;
  /** The whole name of a control where several pickers stand on one page. */
  named?: (control: string) => string | undefined;
  onCreated: (food: Food) => void;
  onCancel?: () => void;
}) {
  const { read, write, run, busy, error } = usePanelRequest();
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(initial);
  const [form, setForm] = useState("");
  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategory] = useState("");
  const create = () =>
    run(async () => {
      setSaving(true);
      try {
        const food = await write<Food>("/catalog/foods", "POST", {
          name,
          form,
          category_id: category || null,
        });
        if (food) onCreated(food);
      } finally {
        setSaving(false);
      }
    });
  const load = () =>
    run(async () => {
      const found = await read<{ categories: Category[] }>(
        "/catalog/categories",
      );
      if (found) setCategories(found.categories);
    });
  return (
    <fieldset className="grid justify-items-start gap-3 rounded-xl border border-line p-4">
      <legend className="float-left font-bold">New household draft</legend>
      <Input
        label="Name"
        className="w-full"
        aria-label={named("Name")}
        autoComplete="off"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Input
        label="Form"
        hint="Such as dried or ground, if that matters"
        className="w-full"
        aria-label={named("Form")}
        autoComplete="off"
        value={form}
        onChange={(e) => setForm(e.target.value)}
      />
      {categories.length > 0 ? (
        <Select
          label="Category"
          className="w-full"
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
        </Select>
      ) : (
        <Button
          aria-label={named("Load categories")}
          disabled={busy}
          onClick={() => void load()}
        >
          Load categories
        </Button>
      )}
      {error && <Problem>{error}</Problem>}
      <div className="flex flex-wrap gap-2">
        <Button
          look="main"
          aria-label={named("Save draft food")}
          disabled={(busy && !saving) || !name.trim()}
          busy={saving && "Saving…"}
          onClick={() => void create()}
        >
          Save draft food
        </Button>
        {onCancel && (
          <Button aria-label={named("Cancel draft")} onClick={onCancel}>
            Cancel draft
          </Button>
        )}
      </div>
    </fieldset>
  );
}
