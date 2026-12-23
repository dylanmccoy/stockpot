import { useRef, useState, type ReactNode } from "react";
import type { Food } from "./Catalog";
import { oneOf, sum } from "./FoodMerge";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";
import "./FoodMerge.css";

type Side = { id: string; name: string };
type PastMerge = {
  id: string;
  created_at: string;
  actor: string;
  undone_at: string | null;
  source: Side;
  survivor: Side;
};
type Merges = { merges: PastMerge[]; merges_truncated: boolean };
/** Goes back as it was, stays with the kept food or belongs to both. */
type Label = "separable" | "independent" | "shared";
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
  later?: Array<{ ref: string; name: string }>;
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
};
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
type Undone = { source_id: string; survivor_id: string };
type Group = "returns" | "stays" | "blocks";
type Line = { key: string; title: string; said: string; more?: string };

const GROUPS: Record<Group, [string, string]> = {
  returns: ["Returns to each food", "Returns"],
  stays: ["Stays as it is", "Stays"],
  blocks: ["Blocks the undo", "Blocks"],
};
const BLOCKED: typeof GROUPS = {
  ...GROUPS,
  returns: ["Would return if nothing blocked the undo", "Would return"],
  stays: ["Would stay as it is", "Would stay"],
};
/** What a food has of its own. Each stays with the food it was saved for. */
const KNOWLEDGE = ["alias", "relationship", "evidence"];

const capital = (words: string) => words[0].toUpperCase() + words.slice(1);
const when = (time: string) => new Date(time).toLocaleString();
const between = ({ source, survivor }: { source: Side; survivor: Side }) =>
  `${source.name} into ${survivor.name}`;

function amount(held: Amount | null, unit: string) {
  if (!held) return "nothing";
  return (
    (held.estimated ? "about " : "") +
    sum(held.value, unit) +
    (held.needs_count ? " (needs a count)" : "")
  );
}

function laterOf({ later, later_truncated }: Balance) {
  if (!later?.length) return undefined;
  return (
    (later_truncated
      ? `Changed since, only the newest ${later.length} shown: `
      : "Changed since: ") + later.map(({ name }) => name).join(", ")
  );
}

function balanceLine(
  balance: Balance,
  { source, survivor }: UndoPreview,
): [Group, Line] {
  const { unit, state, basis, label } = balance;
  const line = {
    key: ["balance", unit, state, basis].join("\n"),
    title: [
      unit === "presence" ? "Stock without an amount" : "Stock in " + unit,
      state,
      basis,
    ]
      .filter(Boolean)
      .join(" · "),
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

/** Every effect of the undo, in the group that says what happens to it. */
function linesOf(result: UndoPreview) {
  const lines: Record<Group, Line[]> = { returns: [], stays: [], blocks: [] };
  for (const balance of result.balances) {
    const [group, line] = balanceLine(balance, result);
    lines[group].push(line);
  }
  // A shared value is one of the blockers already.
  for (const binding of result.bindings.filter((b) => b.label !== "shared")) {
    const [group, line] = bindingLine(binding, result);
    lines[group].push(line);
  }
  for (const { kind, ref, name, reason, private: hidden } of result.blockers)
    lines.blocks.push({
      key: kind + "\n" + ref,
      title: hidden
        ? "Another member’s " + oneOf(kind)
        : `${capital(oneOf(kind))} ${name}`,
      said: reason,
    });
  return lines;
}

function Effects({ result }: { result: UndoPreview }) {
  const lines = linesOf(result);
  return (["blocks", "returns", "stays"] as const).map((group) => {
    // It is no promise while something blocks it.
    const [title, tag] = (result.separable ? GROUPS : BLOCKED)[group];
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

/** Lists the merges behind a food, shows what undoing one would do, and undoes it once that is confirmed. */
export function PastMerges({
  food,
  onUndone,
}: {
  food: Food;
  /** Shows the two foods that are apart again. */
  onUndone: (source: string, survivor: string) => void;
}) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [listed, setListed] = useState<Merges | null>(null);
  const [chosen, setChosen] = useState<PastMerge | null>(null);
  const [shown, setShown] = useState<UndoPreview | null>(null);
  const [note, setNote] = useState("");
  const [undone, setUndone] = useState<PastMerge | null>(null);
  // The server may have undone it although no reply came.
  const [unanswered, setUnanswered] = useState(false);
  const saving = useRef(false);

  async function list() {
    const found = await read<Merges>(
      "/foods/merges?food_id=" + encodeURIComponent(food.id),
    );
    if (found) setListed(found);
  }

  function close() {
    setChosen(null);
    setShown(null);
    setNote("");
    setUnanswered(false);
  }

  async function preview(merge: PastMerge, ready: string) {
    try {
      const result = await read<UndoPreview>(
        `/foods/merges/${encodeURIComponent(merge.id)}/undo/preview`,
        {},
      );
      if (!result) return;
      setShown(result);
      setNote(ready);
    } catch (e) {
      await settled(e);
      throw e;
    }
  }

  /** Someone else undid it, so the list is out of date. */
  async function settled(e: unknown) {
    if (whyRefused(e)?.code !== "already_closed") return;
    close();
    await list();
  }

  const choose = (merge: PastMerge) =>
    run(async () => {
      if (chosen?.id !== merge.id) setShown(null);
      setNote("");
      setUnanswered(false);
      setChosen(merge);
      await preview(merge, "Preview ready. Nothing was changed.");
    });

  // A repeat of the same request is the same undo, so it can follow a lost reply.
  const undo = () =>
    run(async () => {
      if (!chosen || !shown?.separable) return;
      saving.current = true;
      setNote("");
      setUnanswered(false);
      try {
        const done = await write<Undone>(
          `/foods/merges/${encodeURIComponent(chosen.id)}/undo`,
          "POST",
          { preview_digest: shown.preview_digest },
        );
        if (!done) return;
        setUndone(chosen);
        onUndone(done.source_id, done.survivor_id);
      } catch (e) {
        if (whyRefused(e)?.code === "preview_changed") {
          saving.current = false;
          try {
            await preview(
              chosen,
              "Nothing was undone, because these foods changed. Check the new preview.",
            );
          } catch (failed) {
            throw new Error(
              "Nothing was undone, because these foods changed. The new preview failed: " +
                errorText(failed),
            );
          }
          return;
        }
        setUnanswered(!isFinal(e));
        await settled(e);
        throw e;
      } finally {
        saving.current = false;
      }
    });

  if (undone)
    return (
      <section aria-label="Past merges" className="food-merge">
        <p role="status">
          The merge of {between(undone)} was undone. They are two foods again.
        </p>
        <button
          type="button"
          onClick={() => onUndone(undone.source.id, undone.survivor.id)}
        >
          Show both foods
        </button>
      </section>
    );

  function status(): ReactNode {
    if (busy)
      return saving.current
        ? "Undoing the merge…"
        : chosen
          ? "Working out the undo…"
          : "Loading merges…";
    return error ? "" : note;
  }

  return (
    <section aria-label="Past merges" className="food-merge">
      <button
        type="button"
        aria-expanded={!!listed}
        aria-disabled={busy}
        onClick={() => {
          if (busy) return;
          if (!listed) return void run(list);
          close();
          setListed(null);
          setError("");
        }}
      >
        Past merges
      </button>
      <p role="status">{status()}</p>
      {error && (
        <p role="alert">
          {error}
          {unanswered
            ? " It is not known whether the merge was undone. Undo it again to find out. It cannot be undone twice."
            : shown && " The last preview is still shown."}
        </p>
      )}
      {listed && !listed.merges.length && <p>No food was merged here.</p>}
      {!!listed?.merges.length && (
        <ul aria-label="Merges, newest first" className="merge-effects">
          {listed.merges.map((merge) => (
            <li key={merge.id} aria-label={between(merge)}>
              <p>
                <strong>{between(merge)}</strong> · merged by {merge.actor} on{" "}
                {when(merge.created_at)}
                {merge.undone_at && ` · undone on ${when(merge.undone_at)}`}
              </p>
              {!merge.undone_at && (
                <button
                  type="button"
                  aria-disabled={busy}
                  onClick={() => void choose(merge)}
                >
                  Preview the undo of {between(merge)}
                </button>
              )}
              {chosen?.id === merge.id && shown && (
                <section aria-label={"Undo " + between(merge)}>
                  <Effects result={shown} />
                  <button
                    type="button"
                    disabled={!shown.separable}
                    // A disabled button would lose the focus, and the answer can be to press it again.
                    aria-disabled={busy}
                    aria-describedby="merge-undo-reason"
                    onClick={() => void undo()}
                  >
                    Undo this merge
                  </button>
                  <p id="merge-undo-reason">
                    {shown.separable
                      ? `${shown.source.name} becomes a food of its own again, with what is listed above.`
                      : shown.blockers.every((b) => b.kind === "food_merge")
                        ? "A later merge has to be undone first."
                        : "This merge cannot be undone, because of the later changes listed above."}
                  </p>
                </section>
              )}
            </li>
          ))}
        </ul>
      )}
      {listed?.merges_truncated && (
        <p>Showing the newest {listed.merges.length} merges. There are more.</p>
      )}
    </section>
  );
}
