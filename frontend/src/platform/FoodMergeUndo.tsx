import { useRef, useState, type ReactNode } from "react";
import type { Food } from "./Catalog";
import { FoodSplit } from "./FoodSplit";
import {
  between,
  Effects,
  when,
  type Side,
  type UndoPreview,
} from "./foodMergeEffects";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";
import "./FoodMerge.css";

type PastMerge = {
  id: string;
  created_at: string;
  actor: string;
  undone_at: string | null;
  /** It ended in a split and not in an undo. */
  split: boolean;
  source: Side;
  survivor: Side;
};
type Merges = { merges: PastMerge[]; merges_truncated: boolean };
/** How a merge ended. */
export type Ending = "undo" | "split";
type Undone = { source_id: string; survivor_id: string };
/** Lists the merges behind a food, shows what undoing one would do, and undoes it once that is confirmed. */
export function PastMerges({
  food,
  onUndone,
}: {
  food: Food;
  /** Shows the two foods that are apart again. */
  onUndone: (source: string, survivor: string, ending: Ending) => void;
}) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [listed, setListed] = useState<Merges | null>(null);
  const [chosen, setChosen] = useState<PastMerge | null>(null);
  const [shown, setShown] = useState<UndoPreview | null>(null);
  const [note, setNote] = useState("");
  const [undone, setUndone] = useState<PastMerge | null>(null);
  const [splitting, setSplitting] = useState(false);
  const [ended, setEnded] = useState<Ending>("undo");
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
    setSplitting(false);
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
      setSplitting(false);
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
        onUndone(done.source_id, done.survivor_id, "undo");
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
          The merge of {between(undone)} was{" "}
          {ended === "split" ? "split" : "undone"}. They are two foods again.
        </p>
        <button
          type="button"
          onClick={() => onUndone(undone.source.id, undone.survivor.id, ended)}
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
                {merge.undone_at &&
                  ` · ${merge.split ? "split" : "undone"} on ${when(merge.undone_at)}`}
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
              {chosen?.id === merge.id && splitting && (
                <FoodSplit
                  merge={merge}
                  onSplit={(source, survivor) => {
                    setEnded("split");
                    setUndone(merge);
                    onUndone(source, survivor, "split");
                  }}
                  onClosed={(message) =>
                    void run(async () => {
                      close();
                      await list();
                      throw new Error(message);
                    })
                  }
                />
              )}
              {chosen?.id === merge.id && shown && !splitting && (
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
                        ? "A later merge has to be undone or split first."
                        : "This merge cannot be undone, because of the later changes listed above. Split it to say what belongs to which food."}
                  </p>
                  {shown.blockers.some((b) => b.kind !== "food_merge") && (
                    <button
                      type="button"
                      aria-disabled={busy}
                      onClick={() => {
                        if (busy) return;
                        setNote("");
                        setError("");
                        setSplitting(true);
                      }}
                    >
                      Split {between(merge)}
                    </button>
                  )}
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
