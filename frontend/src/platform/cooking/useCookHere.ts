import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Document, Recipe } from "../api";
import { partsOf, type Part, type StoredCookSession } from "../cookSessionApi";
import type { CookPlanView } from "../recipe/planView";
import { usePastLimit } from "../steadyPage";
import { usePanelRequest } from "../usePanelRequest";
import { cookOf, partOf, type Cook, type ReadCook } from "./cooks";
import { urlOf } from "./presses";
import { useCooking } from "./useCooking";

type Snapshot = ReadCook["snapshot"];
/** What was pinned of one part, with the uses it is made of. */
export type Pinned = Part;

const NOTHING: Pinned[] = [];

/**
 * The recipes of a cook as they were when it started. It reads the cook again on each change, so that
 * the next move names the newest progress. What was pinned never changes, so it stays one object.
 */
function usePinned(cook: Cook | null) {
  const { read } = usePanelRequest();
  const { learn } = useCooking();
  const [found, setFound] = useState<{
    id: string;
    snapshot: Snapshot | null;
  } | null>(null);
  const { id, version } = cook ?? {};
  useEffect(() => {
    if (!id) return;
    let current = true;
    read<ReadCook>(urlOf(id)).then(
      (reply) => {
        if (!reply || !current) return;
        learn(id, reply);
        setFound((now) =>
          now?.id === id && now.snapshot
            ? now
            : { id, snapshot: reply.snapshot },
        );
      },
      // The list already says where the cook is. The next change asks again.
      () =>
        current &&
        setFound((now) => (now?.id === id ? now : { id, snapshot: null })),
    );
    return () => {
      current = false;
    };
  }, [read, learn, id, version]);
  const known = found && found.id === id ? found : null;
  const snapshot = known?.snapshot ?? null;
  const parts = useMemo(
    () =>
      snapshot
        ? partsOf({ snapshot } as unknown as StoredCookSession)
        : NOTHING,
    [snapshot],
  );
  return { parts, waiting: !!cook && !known };
}

/** Says once that the cook of this page has ended, when nobody ended it on this device. */
function useEndedElsewhere(recipeId: string, cook: Cook | null) {
  const { read } = usePanelRequest();
  const { cooks, dropped, said, say } = useCooking();
  const latest = useRef(said);
  latest.current = said;
  const last = useRef<Cook | null>(null);
  const told = useRef(false);
  const tell = useCallback(
    (words: string) => {
      // A press has found that out itself, and says what became of it.
      if (/ended/.test(latest.current[recipeId] ?? "")) return;
      told.current = true;
      say(recipeId, words);
    },
    [say, recipeId],
  );
  useEffect(() => {
    const before = last.current;
    last.current = cook;
    if (cook && told.current) {
      // An Undo has brought it back.
      told.current = false;
      say(recipeId, "");
    }
    if (!before || before.id === cook?.id || dropped.has(before.id)) return;
    const still = cooks?.find(({ id }) => id === before.id);
    // Someone started a newer one, or nobody touched it for long and the bar asks.
    if (still && (still.forgotten || partOf(still, recipeId))) return;
    if (still) return tell("This cook was finished elsewhere");
    void read<ReadCook>(urlOf(before.id)).then(
      (reply) =>
        reply &&
        last.current?.id !== before.id &&
        tell(
          reply.state === "abandoned"
            ? "This cook was dropped elsewhere"
            : "This cook was finished elsewhere",
        ),
      () => tell("This cook has ended."),
    );
  }, [cook, cooks, dropped, read, recipeId, say, tell]);
}

/** The cook that the page of a recipe follows, and what was pinned for it. */
export function useCookHere(recipe: Recipe) {
  const { cooks, say } = useCooking();
  const { id } = recipe;
  const cook = useMemo(() => cookOf(cooks ?? [], id), [cooks, id]);
  const part = cook && partOf(cook, id);
  const pinned = usePinned(cook);
  useEndedElsewhere(id, cook);
  useEffect(() => () => say(id, ""), [say, id]);

  // The page opens with the servings of its cook, so it waits for both answers, but not for long.
  const waits = cooks === null || pinned.waiting;
  const late = usePastLimit(waits);
  const [opened, setOpened] = useState(false);
  if (!opened && (!waits || late)) setOpened(true);

  const scope = part?.scope_id;
  const own = pinned.parts.find((each) => each.scope.scope_id === scope);
  const revision = part?.revision_id;
  const same = !part || revision === recipe.revision_id;
  /** The dish as the page reads a plan. Null when it is of another revision. */
  const view = useMemo(
    () =>
      own && same && revision
        ? ({ ...own.plan, revision_id: revision } as unknown as CookPlanView)
        : null,
    [own, same, revision],
  );
  const document: Document | null =
    own?.plan.document ?? (same ? recipe.document : null);
  return {
    cook,
    part,
    /** What was pinned of every part. Empty until it is known. */
    pinned: pinned.parts,
    view,
    /** Whether the cook follows the recipe on the page and not an earlier one. */
    same,
    /** The recipe that is cooked. Null until an earlier one is known. */
    document,
    waiting: !opened,
  };
}
export type CookHere = ReturnType<typeof useCookHere>;
