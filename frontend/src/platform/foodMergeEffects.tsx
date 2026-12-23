import { oneOf, sum } from "./FoodMerge";
import { stockAction } from "./StockPanel";

export type Side = { id: string; name: string };
/**
 * Goes back as it was, stays with the kept food or belongs to both. In a split a relationship
 * can also stay unused, and another member's record follows its own ingredients.
 */
type Label = "separable" | "independent" | "shared" | "unused" | "follows";
/** One change to an amount since the merge. */
export type Later = {
  ref: string;
  action: string;
  amount: string | null;
  unit: string;
  at: string;
};
type Amount = { value: string; estimated: boolean; needs_count: boolean };
type Balance = {
  unit: string;
  state: string;
  basis: string;
  label: Label;
  now: string | null;
  source: Amount | null;
  survivor: Amount | null;
  /** The changes since the merge that stay. */
  later?: Later[];
  /** Only the newest are in `later`. */
  later_truncated?: boolean;
};
type Binding = {
  kind: string;
  ref: string;
  label: Label;
  /** It belongs to another member, so nothing below is sent. */
  private?: true;
  name?: string;
  source?: string | null;
  survivor?: string | null;
  /** What the retired food had and does not get back. */
  lost?: string;
};
type Blocker = {
  kind: string;
  ref: string;
  private?: true;
  name?: string;
  reason: string;
  /** Of a change to an amount. */
  action?: string;
  amount?: string | null;
  unit?: string;
  at?: string;
};
/** What undoing a merge would do. A split shows the same, beside its questions. */
export type UndoPreview = {
  id: string;
  source: Side;
  survivor: Side;
  separable: boolean;
  balances: Balance[];
  bindings: Binding[];
  blockers: Blocker[];
  blocker_count: number;
  preview_digest: string;
};
type Group = "returns" | "stays" | "follows" | "blocks";
type Line = { key: string; title: string; said: string; more?: string };

const GROUPS: Record<Group, [string, string]> = {
  returns: ["Returns to each food", "Returns"],
  stays: ["Stays as it is", "Stays"],
  follows: ["Changes with the split", "Follows its recipe"],
  blocks: ["Blocks the undo", "Blocks"],
};
const BLOCKED: typeof GROUPS = {
  ...GROUPS,
  returns: ["Would return if nothing blocked the undo", "Would return"],
  stays: ["Would stay as it is", "Would stay"],
};
/** What a food has of its own. Each stays with the food it was saved for. */
const KNOWLEDGE = ["alias", "relationship", "evidence"];

export const capital = (words: string) =>
  words[0].toUpperCase() + words.slice(1);
export const when = (time: string) => new Date(time).toLocaleString();
export const between = ({
  source,
  survivor,
}: {
  source: Side;
  survivor: Side;
}) => `${source.name} into ${survivor.name}`;

function amount(held: Amount | null, unit: string) {
  if (!held) return "nothing";
  return (
    (held.estimated ? "about " : "") +
    sum(held.value, unit) +
    (held.needs_count ? " (needs a count)" : "")
  );
}

const DID: Record<string, string> = {
  add: "added",
  remove: "removed",
  recalibrate: "counted as",
  reverse: "undid a change,",
  split: "divided by a later split",
};

/** What a change did and when, so two on one day differ. */
export const told = ({ action, amount, unit, at }: Omit<Later, "ref">) =>
  [
    DID[action] ?? stockAction(action),
    amount !== null && signed(amount, unit, action === "reverse"),
    "· " + when(at),
  ]
    .filter(Boolean)
    .join(" ");

/** An amount that can be below zero, as when a purchase is undone. */
function signed(amount: string, unit: string, change: boolean) {
  const less = amount.startsWith("-");
  const said = sum(less ? amount.slice(1) : amount, unit);
  return change && unit !== "presence" ? (less ? "−" : "+") + said : said;
}

export function laterOf({
  later,
  later_truncated,
}: Pick<Balance, "later" | "later_truncated">) {
  if (!later?.length) return undefined;
  return (
    (later_truncated
      ? `Changed since, only the newest ${later.length} shown: `
      : "Changed since: ") + later.map(told).join(", ")
  );
}

export const stockIn = ({
  unit,
  state,
  basis,
}: Pick<Balance, "unit" | "state" | "basis">) =>
  [
    unit === "presence" ? "Stock without an amount" : "Stock in " + unit,
    state,
    basis,
  ]
    .filter(Boolean)
    .join(" · ");

function balanceLine(
  balance: Balance,
  { source, survivor }: UndoPreview,
): [Group, Line] {
  const { unit, state, basis, label } = balance;
  const line = {
    key: ["balance", unit, state, basis].join("\n"),
    title: stockIn(balance),
  };
  if (label === "shared") {
    const now = balance.now === null ? "Nothing" : sum(balance.now, unit);
    return ["blocks", { ...line, said: `${now} now, for both foods` }];
  }
  const kept = `${survivor.name}: ${amount(balance.survivor, unit)}`;
  if (label === "independent" || !balance.source)
    return ["stays", { ...line, said: kept, more: laterOf(balance) }];
  return [
    "returns",
    {
      ...line,
      said: `${source.name}: ${amount(balance.source, unit)}. ${kept}`,
    },
  ];
}

function bindingLine(
  binding: Binding,
  { source, survivor }: UndoPreview,
): [Group, Line] {
  const { kind, label } = binding;
  const key = kind + "\n" + binding.ref;
  if (label === "follows")
    return [
      "follows",
      {
        key,
        title: "Another member’s " + oneOf(kind),
        said: "Uses the one of the two foods that still fits",
      },
    ];
  if (binding.private)
    return [
      "returns",
      {
        key,
        title: "Another member’s " + oneOf(kind),
        said: "As before the merge, unless they changed it since",
      },
    ];
  const title = `${capital(oneOf(kind))} ${binding.name}`;
  if (label === "independent") {
    const stays = KNOWLEDGE.includes(kind)
      ? `Saved after the merge. Stays with ${binding.source ?? binding.survivor}`
      : binding.survivor
        ? `Changed after the merge. ${survivor.name}: ${binding.survivor}`
        : "Cleared after the merge";
    const lost =
      binding.lost &&
      `${source.name} had ${binding.lost} before the merge and does not get it back`;
    return ["stays", { key, title, said: stays, more: lost }];
  }
  if (label === "unused")
    return [
      "stays",
      {
        key,
        title,
        said: "Stays unused. With a later relationship it would lead back to itself",
        more: "You can approve it again once it no longer does",
      },
    ];
  const said =
    kind === "relationship"
      ? "Used again"
      : kind === "category"
        ? `${survivor.name}: ${binding.survivor ?? "no category"}`
        : `${source.name}: ${binding.source ?? "none"}. ${survivor.name}: ${binding.survivor ?? "none"}`;
  return [
    "returns",
    { key, title: kind === "category" ? "Category" : title, said },
  ];
}

/** Every effect, in the group that says what happens to it. */
function linesOf(
  result: UndoPreview,
  listed: (balance: Balance) => boolean = () => true,
) {
  const lines: Record<Group, Line[]> = {
    returns: [],
    stays: [],
    follows: [],
    blocks: [],
  };
  for (const balance of result.balances.filter(listed)) {
    const [group, line] = balanceLine(balance, result);
    lines[group].push(line);
  }
  // A shared value is one of the blockers already.
  for (const binding of result.bindings.filter((b) => b.label !== "shared")) {
    const [group, line] = bindingLine(binding, result);
    lines[group].push(line);
  }
  for (const blocker of result.blockers) {
    const { kind, ref, name, reason, private: hidden } = blocker;
    const { action, amount = null, unit = "", at } = blocker;
    lines.blocks.push({
      key: kind + "\n" + ref,
      title: hidden
        ? "Another member’s " + oneOf(kind)
        : `${capital(oneOf(kind))} ${action && at ? told({ action, amount, unit, at }) : name}`,
      said: reason,
    });
  }
  return lines;
}

/** What undoing or splitting a merge does by itself. A split asks about the rest, so `asked` leaves that out. */
export function Effects({
  result,
  asked = false,
}: {
  result: UndoPreview;
  asked?: boolean;
}) {
  const lines = linesOf(
    result,
    asked ? ({ label }) => label !== "shared" : undefined,
  );
  const blocked = asked ? result.blockers.length > 0 : !result.separable;
  return (["blocks", "returns", "stays", "follows"] as const).map((group) => {
    // It is no promise while something blocks it.
    const [given, tag] = (blocked ? BLOCKED : GROUPS)[group];
    const title = asked && group === "blocks" ? "Blocks the split" : given;
    if (!lines[group].length) return null;
    return (
      <section key={group} aria-label={title}>
        <h5>{title}</h5>
        <ul className="merge-effects">
          {lines[group].map((line) => (
            <li key={line.key} className="merge-row" data-group={group}>
              <span>{line.title}</span>
              <span className="merge-tags">
                <span className="merge-tag">{tag}</span>
              </span>
              <span>{line.said}</span>
              {line.more && <span>{line.more}</span>}
            </li>
          ))}
        </ul>
        {group === "blocks" &&
          result.blocker_count > result.blockers.length && (
            <p>
              Showing {result.blockers.length} of {result.blocker_count}{" "}
              records.
            </p>
          )}
      </section>
    );
  });
}
