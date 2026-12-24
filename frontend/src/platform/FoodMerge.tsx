import { useEffect, useRef, useState } from "react";
import { changeWord, FoodPicker, foodTitle, type Food } from "./Catalog";
import { RecordRow } from "./foods/Records";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { More } from "./parts/More";
import { Radio } from "./parts/Radio";
import { Problem } from "./parts/Section";
import { capabilities } from "./PreferencesPanel";
import { measured } from "./readableAmount";
import { recorded } from "./stockLevels";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";

type Choice = "keep" | "redirect" | "retire";
type Decisions = Record<string, Choice>;
type Side = {
  requested: { id: string; name: string };
  id: string;
  name: string;
  form: string;
};
type Row = {
  kind: string;
  ref: string;
  mark: string;
  group: "editable" | "pinned" | "immutable";
  treatment:
    | "keep"
    | "change"
    | "move"
    | "retire"
    | "outranked"
    | "resolve"
    | "recompute"
    | "unchanged";
  /** It belongs to another member, so nothing below is sent. */
  private?: true;
  name?: string | null;
  id?: string;
  key?: Record<string, string>;
  version?: number;
  hash?: string;
  binding?: unknown;
  record?: Record<string, unknown>;
  uses?: Array<{ field: string; wording: string | null; id: string }>;
};
type Category = {
  kind: string;
  rows: Row[];
  row_count: number;
  rows_truncated: boolean;
  /** Every row, also those cut from `rows`. */
  marks: Array<{ ref: string; mark: string; name: string | null }>;
};
type Conflict = {
  id: string;
  kind: string;
  rows: Array<{ kind: string; ref: string }>;
  allowed: Choice[];
  decision: Choice | null;
};
type Bucket = {
  unit: string;
  state: string;
  basis: string;
  form: string;
  active: string | null;
  stale: string | null;
  /** The one balance the merge leaves, or null where words disagree. */
  total: string | null;
  needs_count: boolean;
  in_use: boolean;
  amounts: Array<{
    food_id: string;
    value: string;
    estimated: boolean;
    stale: boolean;
  }>;
};
export type MergePreview = {
  source: Side;
  survivor: Side;
  categories: Category[];
  buckets: Bucket[];
  tracking: {
    source: string;
    survivor: string;
    proposed: string;
    /** The mode if the survivor keeps its own, in the category chosen so far. */
    kept: string;
    /** An open decision can still give another mode. */
    open: boolean;
  };
  conflicts: Conflict[];
  not_listed: string[];
  confirmable: boolean;
  preview_digest: string;
};
type Change = { place: string; text: string };
type Shown = {
  result: MergePreview;
  /** The digest before any decision, so two previews can be compared. */
  undecided: string;
  /** What is different from the preview before. */
  changes: Change[];
  /** How many decisions were about something that changed since. */
  askAgain: number;
  note: string;
};

/** The heading for each kind of row, and one row of it in a sentence. */
const KINDS: Record<string, [string, string]> = {
  food: ["Foods", "food"],
  category: ["Categories", "category"],
  alias: ["Aliases", "alias"],
  relationship: ["Relationships", "relationship"],
  setting: ["Tracking settings", "tracking setting"],
  balance: ["Stock amounts", "stock amount"],
  default: ["Saved package sizes", "package size"],
  accounting_unit: ["Saved accounting units", "accounting unit"],
  evidence: ["Measurements", "measurement"],
  manual_preference: ["Manual preferences", "manual preference"],
  learned_preference: ["Learned preferences", "learned preference"],
  learning_reset: ["Learning started again", "learning reset"],
  grocery_list: ["Grocery lists", "grocery list"],
  grocery_meal: ["Meals in grocery lists", "meal in a grocery list"],
  shopping_item: ["Shopping list", "shopping list item"],
  cooking_plan: ["Cooking plans", "cooking plan"],
  meal: ["Meals", "meal"],
  recipe_revision: ["Recipe revisions", "recipe revision"],
  import_draft: ["Import drafts", "import draft"],
  engineering_conversion: ["Engineering conversions", "engineering conversion"],
  prompt_exchange: ["Prompt exchanges", "prompt exchange"],
  food_proposal: ["Food proposals", "food proposal"],
  cook_review: ["Cook reviews of a recipe", "cook review"],
  cook_session: ["Cook sessions", "cook session"],
  meal_cook_review: ["Cook reviews of a meal", "meal cook review"],
  cook_record: ["Cook records of a recipe", "cook record"],
  meal_cook_record: ["Cook records of a meal", "meal cook record"],
  leftover_credit: ["Leftovers added to stock", "leftover"],
  stock_change: ["Stock changes", "stock change"],
  food_merge: ["Merges", "merge"],
};
const NOT_LISTED: Record<string, string> = {
  saved_replies: "saved replies",
  observations: "recorded observations",
  learning_runs: "learning runs",
  background_jobs: "background jobs",
};
const GROUPS = {
  editable: "Editable",
  pinned: "Pinned",
  immutable: "Permanent",
};
const PREFERENCES = new Map<string, string>(capabilities);

const heading = (kind: string) => KINDS[kind]?.[0] ?? kind;
export const oneOf = (kind: string) => KINDS[kind]?.[1] ?? kind;
const aboutCategory = (row: Row) =>
  row.kind === "category" || row.record?.scope === "category";
/** A stock change is named after its action and day. The action is a word for the program. */
const nameOf = (kind: string, name: string) =>
  kind === "stock_change" ? name.replace(/^\w+/, changeWord) : name;
const placeOf = (kind: string, ref: string) => kind + " " + ref;
const text = (value: unknown) => (typeof value === "string" ? value : "");
export const sum = (value: string, unit: string) =>
  unit === "presence" ? recorded(value, unit) : measured(value, unit);

/** What a row says, apart from which food it is about. */
function valueOf(row: Row): string {
  const record = row.record ?? {};
  switch (row.kind) {
    case "balance":
      return sum(text(record.value), text(record.unit));
    case "default":
      return measured(text(record.size), text(record.unit));
    case "accounting_unit":
      return text(record.unit);
    case "setting":
      return text(record.mode) || "no setting";
    case "relationship":
      return [
        row.name,
        record.quantity_factor && "× " + text(record.quantity_factor),
        record.note,
      ]
        .filter(Boolean)
        .join(" · ");
    case "manual_preference":
    case "learned_preference": {
      // A choice of food is an ID, and the name already says which food.
      const chosen = text(record.capability).startsWith("food.")
        ? ""
        : measured(text(record.value), text(record.unit));
      return [PREFERENCES.get(text(record.capability)), chosen]
        .filter(Boolean)
        .join(" · ");
    }
  }
  return "";
}

const marksOf = (result: MergePreview) =>
  new Map(
    result.categories.flatMap(({ kind, marks }) =>
      marks.map((row) => [placeOf(kind, row.ref), { kind, ...row }] as const),
    ),
  );

/** Names each row that is new, gone or different, also one that was cut. */
function changesSince(before: Shown, after: MergePreview, undecided: string) {
  const old = marksOf(before.result);
  const now = marksOf(after);
  const changes: Change[] = [];
  const add = (place: string, what: string) => {
    const { kind, name } = (now.get(place) ?? old.get(place))!;
    // A row of another member has no name. Removed recipes have none either.
    const said = name
      ? oneOf(kind) + " " + nameOf(kind, name)
      : "A " + oneOf(kind);
    changes.push({
      place,
      text: said[0].toUpperCase() + said.slice(1) + " " + what,
    });
  };
  for (const [place, { mark }] of now) {
    if (!old.has(place)) add(place, "is new.");
    else if (old.get(place)!.mark !== mark) add(place, "changed.");
  }
  for (const place of old.keys())
    if (!now.has(place)) add(place, "is no longer listed.");
  if (!changes.length && before.undecided !== undecided)
    changes.push({
      place: "",
      text:
        before.result.tracking.proposed !== after.tracking.proposed
          ? "The proposed tracking changed."
          : "The proposed result changed.",
    });
  return changes;
}

/** The decisions whose conflict still has the same rows and answers, none of them changed. */
function stillApplying(
  decisions: Decisions,
  before: MergePreview | null,
  after: MergePreview,
): Decisions {
  if (!before) return {};
  const old = marksOf(before);
  const now = marksOf(after);
  const rows = (result: MergePreview, id: string) =>
    result.conflicts.find((conflict) => conflict.id === id);
  const places = (conflict: Conflict) =>
    conflict.rows.map((row) => placeOf(row.kind, row.ref));
  return Object.fromEntries(
    Object.entries(decisions).filter(([id, choice]) => {
      const [was, is] = [rows(before, id), rows(after, id)];
      return (
        was &&
        is?.allowed.includes(choice) &&
        // Keeping no setting means the category’s mode, which no row shows. Only a reply
        // that took the decisions has the category chosen so far.
        (is.kind !== "tracking" ||
          choice !== "keep" ||
          !is.decision ||
          before.tracking.kept === after.tracking.kept) &&
        places(was).join("\n") === places(is).join("\n") &&
        places(is).every(
          (place) =>
            now.has(place) && old.get(place)?.mark === now.get(place)?.mark,
        )
      );
    }),
  );
}

/** What a conflict is about and what each answer does. */
function question(conflict: Conflict, result: MergePreview) {
  const { source, survivor, tracking, categories } = result;
  const all = categories.flatMap((category) => category.rows);
  const rows = conflict.rows.flatMap(
    (wanted) =>
      all.find((row) => row.kind === wanted.kind && row.ref === wanted.ref) ??
      [],
  );
  const [other, own] = rows;
  const surviving = foodTitle(survivor);
  const retired = foodTitle(source);
  const category = (side: Side) =>
    all.find((row) => row.kind === "category" && row.binding === side.id)
      ?.name ?? "no category";
  const answers = (keep: string, redirect: string) => ({
    keep: "Keep the surviving food’s: " + keep,
    redirect: "Use the retired food’s: " + redirect,
    retire: "",
  });
  switch (conflict.kind) {
    case "form":
      return {
        title: `${retired} and ${surviving} have different forms`,
        help: conflict.allowed.length
          ? "Stock does not record a form, so the amounts would be combined."
          : "Stock does not record a form, so these foods cannot be merged.",
        answers: answers(survivor.form || "no form", source.form),
      };
    case "category":
      return {
        title: `${retired} and ${surviving} are in different categories`,
        help: "",
        answers: answers(category(survivor), category(source)),
      };
    case "tracking": {
      // Without a setting of its own, the rows after the first are of categories.
      const mode = own?.record?.scope === "food" && own.record.mode;
      return {
        // Both can be tracked alike now, while another category would change that.
        title: `${other?.name ?? retired} has its own tracking setting`,
        help: "",
        answers: answers(
          mode
            ? valueOf(own)
            : `no setting of its own, which gives ${tracking.kept}`,
          other ? valueOf(other) : tracking.source,
        ),
      };
    }
    case "duplicate":
      return {
        title: `${other?.name} would be saved twice`,
        help: "",
        answers: answers(own ? valueOf(own) : "", other ? valueOf(other) : ""),
      };
    case "self_link":
    case "cycle":
      return {
        title: `Relationship ${other?.name}`,
        help:
          conflict.kind === "cycle"
            ? "After the merge it would lead back to where it starts."
            : "After the merge it would link the food to itself.",
        answers: { keep: "", redirect: "", retire: "Stop using it" },
      };
  }
  // Values of one kind in one place, such as the package size in grams. The two names can be the same.
  const said = (row?: Row) => (row ? valueOf(row) + ` (${row.name})` : "");
  return {
    title: `Different ${KINDS[conflict.kind]?.[0].toLowerCase() ?? "values"}: ${[
      ...new Set([other?.name, own?.name].filter(Boolean)),
    ].join(" and ")}`,
    help: "",
    answers: answers(said(own), said(other)),
  };
}

/** Where a row goes. What stock is then worth is only said in the stock section. */
function treatmentText(row: Row, source: string, survivor: string) {
  switch (row.treatment) {
    case "keep":
      return row.kind === "balance"
        ? `Stays with ${survivor}. See “Stock after the merge”`
        : "Stays as it is";
    case "change":
      return row.kind === "food"
        ? "Stays, but takes the category of the retired food"
        : "Stays, but would pick " + survivor;
    case "move":
      if (row.private) return "Carries over";
      return (
        "Carries over to " +
        survivor +
        (row.kind === "balance" ? ". See “Stock after the merge”" : "")
      );
    case "retire":
      if (row.private) return "Their choice for the surviving food stays";
      if (row.kind === "food") return "Would be retired";
      // A category and its setting still serve its other foods.
      return aboutCategory(row)
        ? "Not used by " + survivor
        : "Not used after the merge";
    case "outranked":
      if (row.private) return "Another choice of theirs is used instead";
      if (row.kind === "setting")
        return `Does not decide, because ${survivor} would have its own setting`;
      return `The saved ${row.record?.capability === "purchase.size" ? "package size" : "accounting unit"} is used instead`;
    case "resolve":
      return row.private
        ? "Stays as written, read as the surviving food"
        : `Stays as written. Where it names ${source}, it is read as ${survivor}`;
    case "recompute":
      return "Worked out again from past choices";
    case "unchanged":
      return "Never changes";
  }
}

function MergeRow({
  row,
  source,
  survivor,
  asked,
  changed,
  dev,
}: {
  row: Row;
  source: string;
  survivor: string;
  asked: boolean;
  changed: boolean;
  /** Also say which record it is, and of which version. */
  dev: boolean;
}) {
  const wordings = [
    ...new Set((row.uses ?? []).flatMap((use) => use.wording ?? [])),
  ];
  const place =
    row.id ??
    Object.values(row.key ?? {})
      .filter(Boolean)
      .join(" · ");
  return (
    <RecordRow
      title={
        row.private
          ? "Another member’s " + oneOf(row.kind)
          : [
              row.name ? nameOf(row.kind, row.name) : "Removed recipe",
              valueOf(row),
            ]
              .filter((part, n, parts) => part && parts.indexOf(part) === n)
              .join(" · ")
      }
      tags={[GROUPS[row.group], ...(row.record?.stale ? ["Out of date"] : [])]}
      changed={changed && "Changed since the last preview"}
    >
      <span>
        {/* The source is retired whatever the answers are. */}
        {asked && !(row.kind === "food" && row.treatment === "retire")
          ? "Depends on a decision above"
          : treatmentText(row, source, survivor)}
      </span>
      {!!wordings.length && <span>Used as {wordings.join(", ")}</span>}
      {dev && (
        <small className="text-sm text-quiet">
          Reference {row.private ? row.ref.slice(0, 12) : place} ·{" "}
          {row.version !== undefined
            ? "version " + row.version
            : "content " + (row.hash ?? row.mark).slice(0, 12)}
        </small>
      )}
    </RecordRow>
  );
}

function StockAmounts({
  result,
  formOpen,
}: {
  result: MergePreview;
  /** The form decision is open. */
  formOpen: boolean;
}) {
  const { buckets, survivor, tracking, categories } = result;
  const foods = categories.find(({ kind }) => kind === "food")?.rows ?? [];
  const named = (id: string) =>
    (foods.find((row) => row.id === id)?.name ?? "Merged food") +
    (id === survivor.id ? " (kept)" : " (retired)");
  // Until a form is decided, an amount of another form is kept apart.
  const amountsOpen =
    tracking.open ||
    (formOpen && buckets.some((bucket) => bucket.form !== survivor.form));
  return (
    <section aria-label="Stock after the merge" className="grid gap-2">
      <h4 className="font-bold">Stock after the merge</h4>
      {!buckets.length && <p>Neither food has stock.</p>}
      {!!buckets.length && amountsOpen && (
        <p>These amounts can change with the decisions above.</p>
      )}
      {buckets.map((bucket) => {
        const total =
          bucket.total !== null &&
          (bucket.amounts.some((amount) => amount.estimated) ? "about " : "") +
            sum(bucket.total, bucket.unit);
        const title = [
          bucket.unit === "presence"
            ? "Without an amount"
            : "Counted in " + (bucket.unit === "unit" ? "units" : bucket.unit),
          bucket.form,
          bucket.state,
          bucket.basis,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <section
            key={[bucket.unit, bucket.state, bucket.basis, bucket.form].join(
              "\n",
            )}
            aria-label={title}
            className="grid gap-1"
          >
            <h5 className="font-semibold">{title}</h5>
            <ul>
              {bucket.amounts.map((amount, n) => (
                <li key={n}>
                  {named(amount.food_id)} ·{" "}
                  {(amount.estimated ? "about " : "") +
                    sum(amount.value, bucket.unit)}{" "}
                  now{bucket.in_use && amount.stale && " · needs a count"}
                </li>
              ))}
            </ul>
            {!bucket.in_use ? (
              <p>
                Kept but not tracked, because the proposed tracking is “
                {tracking.proposed}”.
              </p>
            ) : (
              <>
                {total && !bucket.needs_count && (
                  <p>
                    <strong className="font-bold">
                      Proposed total · {total}
                    </strong>
                    . This is not stock on hand.
                  </p>
                )}
                {bucket.needs_count && (
                  <p>
                    {total
                      ? `Count needed: the merge leaves ${total}, and all of it waits for a count.`
                      : "Count needed: the foods disagree."}
                  </p>
                )}
              </>
            )}
          </section>
        );
      })}
      <p>
        Tracking ·{" "}
        {tracking.source === tracking.proposed &&
        tracking.survivor === tracking.proposed
          ? `${tracking.proposed} for both foods, unchanged`
          : `${tracking.source} (retired) and ${tracking.survivor} (kept) now, ${tracking.proposed} proposed`}
        {tracking.open && ". This can change with the decisions above"}
      </p>
    </section>
  );
}

/** Which food each side stands for once earlier merges are followed. */
function Effective({ side, verb }: { side: Side; verb: string }) {
  return (
    <li>
      {verb} · <strong className="font-bold">{foodTitle(side)}</strong>
      {side.requested.id !== side.id &&
        `. You chose ${side.requested.name}, which was merged into it earlier.`}
    </li>
  );
}

/** What merging does, for someone who reads nothing else. The full list has the rest. */
function inOneSentence(result: MergePreview, decided: boolean) {
  const { source, survivor, buckets, categories } = result;
  const used = buckets.filter((bucket) => bucket.in_use);
  const amounts = used.map(({ total, unit, amounts }) =>
    [
      amounts.some(({ estimated }) => estimated) && "about",
      total !== null && sum(total, unit),
    ]
      .filter(Boolean)
      .join(" "),
  );
  const left = used.some((bucket) => bucket.needs_count)
    ? "with stock that needs a new count"
    : !used.length
      ? "without tracked stock"
      : used.every(({ unit }) => unit === "presence")
        ? `marked “${amounts.join(", ")}”`
        : "with " + amounts.join(" and ") + " in stock";
  // What is resolved stays as written, such as each revision of a recipe.
  const changes = ({ treatment }: Row) =>
    !["keep", "unchanged", "resolve"].includes(treatment);
  const others = categories.filter(
    ({ kind, rows }) =>
      // These are said already, and a category still serves its other foods.
      !["food", "balance", "category"].includes(kind) && rows.some(changes),
  );
  const changing = others.flatMap(({ rows }) => rows.filter(changes)).length;
  const cut = others.some((each) => each.rows_truncated);
  const count = changing + (cut ? " or more" : "");
  const records = changing === 1 && !cut ? "record changes" : "records change";
  return (
    (decided ? "Merging" : "With your decisions so far, merging") +
    ` retires ${foodTitle(source)} and leaves ${foodTitle(survivor)} ${left}` +
    (changing ? `, and ${count} other ${records} with it.` : ".")
  );
}

type Merged = { id: string; survivor_id: string };

/** Shows what merging a food into another would touch, and merges it once that is confirmed. */
export function FoodMerge({
  food,
  dev = false,
  onMerged,
}: {
  food: Food;
  /** Say of each record which one it is. */
  dev?: boolean;
  /** Opens the food that was kept. */
  onMerged: (survivor: string) => void;
}) {
  const { read, write, run, busy: saving, error, setError } = usePanelRequest();
  const [open, setOpen] = useState(false);
  const [survivor, setSurvivor] = useState<Food | null>(null);
  const [decisions, setDecisions] = useState<Decisions>({});
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [merged, setMerged] = useState<{ id: string; name: string } | null>(
    null,
  );
  // The server may have merged them although no reply came.
  const [unanswered, setUnanswered] = useState(false);
  // Only the latest preview may be shown. An earlier one can be for another food.
  const sequence = useRef(0);
  const status = useRef<HTMLParagraphElement>(null);
  const arriving = useRef(false);
  useEffect(() => {
    if (!arriving.current || (!shown && !error)) return;
    arriving.current = false;
    // On a phone the first preview starts far below the food that was pressed.
    status.current?.scrollIntoView?.();
  }, [shown, error]);

  async function preview(
    target: Food,
    chosen: Decisions,
    before: Shown | null,
    /** Why this was asked, unless someone asked for it. */
    cause?: "decided" | "refused",
  ) {
    const asked = ++sequence.current;
    setBusy(true);
    setError("");
    const ask = (sent: Decisions) =>
      read<MergePreview>("/foods/merges/preview", {
        source_id: food.id,
        survivor_id: target.id,
        decisions: sent,
      });
    try {
      // A decision for a conflict that is gone is refused, so look at the conflicts first.
      const undecided = await ask({});
      let result = undecided;
      let sent: Decisions = {};
      let applying = chosen;
      for (;;) {
        if (!result || !undecided || asked !== sequence.current) return;
        applying = stillApplying(applying, before?.result ?? null, result);
        // It can shrink while asking, but never grows.
        if (Object.keys(applying).length === Object.keys(sent).length) break;
        sent = applying;
        result = await ask(sent);
      }
      const changes = before
        ? changesSince(before, result, undecided.preview_digest)
        : [];
      setDecisions(applying);
      setShown({
        result,
        undecided: undecided.preview_digest,
        // A decision keeps what the last refresh found on screen.
        changes:
          cause === "decided" && !changes.length ? before!.changes : changes,
        askAgain: result.conflicts.filter(
          ({ id }) => id in chosen && !(id in applying),
        ).length,
        note:
          cause === "refused"
            ? "Nothing was merged, because these foods changed. Check the new preview and merge again."
            : !before
              ? "Preview ready."
              : changes.length
                ? "Some records changed since the last preview."
                : cause
                  ? "Preview updated."
                  : "Nothing changed since the last preview.",
      });
    } catch (e) {
      if (asked === sequence.current)
        setError(
          (cause === "refused"
            ? "Nothing was merged, because these foods changed. The new preview failed: "
            : "") + errorText(e),
        );
    } finally {
      if (asked === sequence.current) setBusy(false);
    }
  }

  function choose(target: Food) {
    setSurvivor(target);
    setUnanswered(false);
    setShown(null);
    setDecisions({});
    arriving.current = true;
    void preview(target, {}, null);
  }

  // It shows at once and stays if the preview fails. "Preview again" sends it.
  function decide(conflict: string, choice: Choice) {
    if (!survivor) return;
    const next = { ...decisions, [conflict]: choice };
    setDecisions(next);
    setUnanswered(false);
    void preview(survivor, next, shown, "decided");
  }

  // A repeat of the same request is the same merge, so it can follow a lost reply.
  const merge = () =>
    run(async () => {
      if (!survivor || !shown || busy) return;
      setUnanswered(false);
      try {
        const done = await write<Merged>("/foods/merges", "POST", {
          source_id: food.id,
          survivor_id: survivor.id,
          decisions,
          preview_digest: shown.result.preview_digest,
        });
        if (!done) return;
        setMerged({ id: done.survivor_id, name: shown.result.survivor.name });
        onMerged(done.survivor_id);
      } catch (e) {
        const refused = whyRefused(e);
        if (refused?.code === "preview_changed") {
          await preview(survivor, decisions, shown, "refused");
          return;
        }
        setUnanswered(!isFinal(e));
        throw e;
      }
    });

  const result = shown?.result;
  const conflicts = result?.conflicts ?? [];
  const impossible = conflicts.some((c) => !c.allowed.length);
  const undecided = conflicts.filter(
    (c) => c.allowed.length && !decisions[c.id],
  );
  // The rows follow the last reply, which may not have taken the decision on screen yet.
  const isWaiting = (c: Conflict) =>
    !!c.allowed.length && (!c.decision || c.decision !== decisions[c.id]);
  // A form decides no row, and keeping the category is no choice when nothing else is offered.
  const changesRows = (c: Conflict) =>
    isWaiting(c) &&
    c.kind !== "form" &&
    !(c.kind === "category" && c.allowed.length === 1);
  const waiting = new Set(
    conflicts
      .filter(changesRows)
      .flatMap((c) => c.rows.map((row) => placeOf(row.kind, row.ref))),
  );
  const changed = new Set(shown?.changes.map((change) => change.place));
  const surviving = result ? foodTitle(result.survivor) : "";
  // The digest on screen must be of the decisions on screen.
  const covered = !!result?.confirmable && !conflicts.some((c) => isWaiting(c));
  // The categories and their settings wait for the same answer as the two foods.
  const categoryOpen = conflicts.some(
    (c) => c.kind === "category" && changesRows(c),
  );
  if (merged)
    return (
      <section aria-label="Merge this food" className="grid gap-3">
        <p role="status">
          {foodTitle(food)} was merged into {merged.name}.
        </p>
        <Button
          className="justify-self-start"
          onClick={() => onMerged(merged.id)}
        >
          Open {merged.name}
        </Button>
      </section>
    );
  return (
    <section aria-label="Merge this food" className="grid w-full gap-4">
      <Button
        className="justify-self-start"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Merge into another food
      </Button>
      {open && (
        <>
          <p>
            Choose the food to keep. {foodTitle(food)} would be retired.
            Previewing the merge saves nothing.
          </p>
          {/* The reply that is on its way is about the food chosen now. */}
          <fieldset disabled={saving}>
            <FoodPicker
              initial=""
              subject="the food to keep"
              onSelect={(target) => choose(target)}
            />
          </fieldset>
          {survivor && (
            <Button
              className="justify-self-start"
              disabled={saving}
              onClick={() => void preview(survivor, decisions, shown)}
            >
              Preview again
            </Button>
          )}
          <p role="status" ref={status}>
            {busy ? "Working out the merge…" : error ? "" : shown?.note}
          </p>
          {error && (
            <Problem>
              {error}
              {unanswered
                ? " It is not known whether the foods were merged. Merge again to find out. It cannot merge them twice."
                : shown && " The last preview is still shown."}
            </Problem>
          )}
          {!!shown?.changes.length && (
            <section aria-label="Changed since the last preview">
              <Card tone="notice" className="grid gap-2 p-4">
                <h4 className="font-bold">Changed since the last preview</h4>
                <ul className="grid gap-1">
                  {shown.changes.map((change, n) => (
                    <li key={n}>{change.text}</li>
                  ))}
                </ul>
              </Card>
            </section>
          )}
          {!!shown?.askAgain && (
            <p>
              {shown.askAgain === 1
                ? "One decision was about a changed value. Decide it again."
                : shown.askAgain +
                  " decisions were about changed values. Decide them again."}
            </p>
          )}
          {shown && result && (
            <>
              <ul className="grid gap-1">
                <Effective side={result.source} verb="Retire" />
                <Effective side={result.survivor} verb="Keep" />
              </ul>
              {!impossible && (
                <Card tone="notice" className="p-4">
                  <p>{inOneSentence(result, !conflicts.some(isWaiting))}</p>
                </Card>
              )}
              {!!result.conflicts.length && (
                <section aria-label="Decisions" className="grid gap-4">
                  <h4 className="font-bold">Decisions</h4>
                  {result.conflicts.map((conflict) => {
                    const { title, help, answers } = question(conflict, result);
                    return (
                      <fieldset key={conflict.id} className="grid gap-1">
                        <legend className="font-semibold">
                          {title}
                          {!conflict.allowed.length
                            ? " · cannot be merged"
                            : !decisions[conflict.id] && " · not decided"}
                        </legend>
                        {help && <p>{help}</p>}
                        {conflict.allowed.map((choice) => (
                          <Radio
                            key={choice}
                            name={"merge " + conflict.id}
                            checked={decisions[conflict.id] === choice}
                            disabled={saving}
                            onChange={() => decide(conflict.id, choice)}
                          >
                            {answers[choice]}
                          </Radio>
                        ))}
                      </fieldset>
                    );
                  })}
                </section>
              )}
              <More title="Everything this merge changes">
                <StockAmounts
                  result={result}
                  formOpen={conflicts.some(
                    (c) => c.kind === "form" && isWaiting(c),
                  )}
                />
                <section
                  aria-label="Records this merge touches"
                  className="grid gap-4"
                >
                  <h4 className="font-bold">Records this merge touches</h4>
                  {result.categories.map((category) => (
                    <section
                      key={category.kind}
                      aria-label={heading(category.kind)}
                      className="grid gap-2"
                    >
                      <h5 className="font-semibold">
                        {heading(category.kind)} · {category.row_count}
                        {category.marks.some(({ ref }) =>
                          changed.has(placeOf(category.kind, ref)),
                        ) && " · changed"}
                      </h5>
                      <ul className="grid gap-2">
                        {category.rows.map((row) => {
                          const place = placeOf(row.kind, row.ref);
                          return (
                            <MergeRow
                              key={row.ref}
                              row={row}
                              source={foodTitle(result.source)}
                              survivor={surviving}
                              asked={
                                aboutCategory(row)
                                  ? categoryOpen ||
                                    // Not even a setting of the food changes this one.
                                    (waiting.has(place) &&
                                      row.treatment !== "retire")
                                  : waiting.has(place)
                              }
                              changed={changed.has(place)}
                              dev={dev}
                            />
                          );
                        })}
                      </ul>
                      {category.rows_truncated && (
                        <p>
                          Showing {category.rows.length} of {category.row_count}
                          . The preview covers all of them.
                        </p>
                      )}
                    </section>
                  ))}
                  <p>
                    Not listed, because they are kept copies:{" "}
                    {result.not_listed
                      .map((name) => NOT_LISTED[name] ?? name)
                      .join(", ")}
                    .
                  </p>
                </section>
              </More>
              <Button
                look="main"
                className="justify-self-start"
                disabled={!covered}
                busy={saving && "Merging…"}
                // A press meanwhile does nothing, and it keeps the focus.
                aria-disabled={busy || saving}
                aria-describedby="merge-reason"
                onClick={() => void merge()}
              >
                Merge foods
              </Button>
              <p id="merge-reason">
                {impossible
                  ? "These foods cannot be merged, because their forms are different."
                  : undecided.length
                    ? `Decide ${undecided.length} more first.`
                    : covered || busy
                      ? "Later changes can prevent an undo."
                      : "The last decision was not saved in the preview. Preview again first."}
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}
