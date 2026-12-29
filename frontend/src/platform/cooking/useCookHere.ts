import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RequestError, type Document, type Recipe } from "../api";
import { partsOf, type Part, type StoredCookSession } from "../cookSessionApi";
import type { CookPlanView } from "../recipe/planView";
import { OPENING_LIMIT_MS, usePastLimit } from "../steadyPage";
import { usePanelRequest } from "../usePanelRequest";
import { inTime } from "../usePoll";
import { cookOf, partOf, type Cook, type ReadCook } from "./cooks";
import { urlOf } from "./presses";
import { HAS_ENDED } from "./stepTaps";
import { useCooking } from "./useCooking";

type Snapshot = ReadCook["snapshot"];
/** What was pinned of one part, with the uses it is made of. */
export type Pinned = Part;

const NOTHING: Pinned[] = [];

const RETRY_MS = 5000;
/** Asking again gives the same answer: signed out, or no such cook. */
const isGone = (error: unknown) =>
  error instanceof RequestError && [401, 404].includes(error.status);
/**
 * The recipes of a cook as they were when it started. It reads the cook again on each change, which
 * tells whether someone else has moved while a step is on its way. What was pinned never changes, so it stays one object.
 * Until it is known, a read that fails or hangs is asked again.
 */
function usePinned(cook: Cook | null) {
  const { read } = usePanelRequest();
  const { heard } = useCooking();
  const [found, setFound] = useState<{
    id: string;
    snapshot: Snapshot | null;
  } | null>(null);
  const { id, version } = cook ?? {};
  const [tries, setTries] = useState(0);
  const pinnedOf = useRef<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let current = true;
    let again: ReturnType<typeof setTimeout>;
    inTime((signal) => read<ReadCook>(urlOf(id), undefined, signal)).then(
      (reply) => {
        if (!reply || !current) return;
        heard(id, reply);
        pinnedOf.current = id;
        setFound((now) =>
          now?.id === id && now.snapshot
            ? now
            : { id, snapshot: reply.snapshot },
        );
      },
      (error) => {
        if (!current) return;
        setFound((now) => (now?.id === id ? now : { id, snapshot: null }));
        // The list already says where the cook is, so what is pinned is all that is missing.
        if (pinnedOf.current !== id && !isGone(error))
          again = setTimeout(() => setTries((n) => n + 1), RETRY_MS);
      },
    );
    return () => {
      current = false;
      clearTimeout(again);
    };
  }, [read, heard, id, version, tries]);
  const known = found && found.id === id ? found : null;
  const snapshot = known?.snapshot ?? null;
  const parts = useMemo(
    () =>
      snapshot
        ? partsOf({ snapshot } as unknown as StoredCookSession)
        : NOTHING,
    [snapshot],
  );
  return { parts, waiting: !!cook && !known, failed: !!known && !snapshot };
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
      if (latest.current[recipeId]?.startsWith(HAS_ENDED)) return;
      told.current = true;
      say(recipeId, words);
    },
    [say, recipeId],
  );
  useEffect(() => {
    const before = last.current;
    last.current = cook;
    const past = latest.current[recipeId]?.startsWith(HAS_ENDED);
    if (cook && (told.current || (!before && past))) {
      // An Undo has brought it back, or there is a new one.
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
      () => tell(HAS_ENDED + "."),
    );
  }, [cook, cooks, dropped, read, recipeId, say, tell]);
}

/**
 * Whether the recipe on the page is the newest one, for a cook of another revision. A page that was
 * left open can be the old one itself, and then it is read again. Null until that is known.
 */
function useNewest(
  recipe: Recipe,
  cooked: string | undefined,
  reload: () => void,
) {
  const { read } = usePanelRequest();
  const { id, revision_id } = recipe;
  const about =
    cooked && cooked !== revision_id ? `${cooked} ${revision_id}` : null;
  const [answer, setAnswer] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    if (!about) return;
    let current = true;
    let again: ReturnType<typeof setTimeout>;
    inTime((signal) =>
      read<Recipe>("/recipes/" + encodeURIComponent(id), undefined, signal),
    ).then(
      (now) => {
        if (!now || !current) return;
        if (now.revision_id !== revision_id) latest.current();
        else setAnswer(about);
      },
      () => {
        if (current) again = setTimeout(() => setTries((n) => n + 1), RETRY_MS);
      },
    );
    return () => {
      current = false;
      clearTimeout(again);
    };
  }, [read, id, revision_id, about, tries]);
  return !about || answer === about || null;
}

/** The cook that the page of a recipe follows, and what was pinned for it. */
export function useCookHere(recipe: Recipe, onReload: () => void) {
  const { cooks, say, left } = useCooking();
  const { id } = recipe;
  const cook = useMemo(() => cookOf(cooks ?? [], id), [cooks, id]);
  const part = cook && partOf(cook, id);
  const pinned = usePinned(cook);
  useEndedElsewhere(id, cook);
  const newest = useNewest(recipe, part?.revision_id, onReload);
  useEffect(
    () => () => {
      say(id, "");
      left(id);
    },
    [say, left, id],
  );

  // The page opens with the servings of its cook, so it waits for both answers, but not for long.
  const waits = cooks === null || pinned.waiting || newest === null;
  const late = usePastLimit(waits);
  const [opened, setOpened] = useState(false);
  // A cook that just began is read in a moment, so nothing is said of it before it takes long.
  const [slow, setSlow] = useState<string | null>(null);
  const unread = pinned.waiting ? (cook?.id ?? null) : null;
  if (!opened && (!waits || late)) {
    setOpened(true);
    setSlow(unread);
  }
  useEffect(() => {
    if (!unread) return;
    const limit = setTimeout(() => setSlow(unread), OPENING_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [unread]);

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
    /** What was pinned could not be read, or takes long. */
    unread: pinned.failed || (!!unread && slow === unread),
    /** Whether the cook follows the recipe on the page and not an earlier one. */
    same,
    /** The recipe was changed after this cook started. */
    earlier: !!cook && !same && newest === true,
    /** The recipe that is cooked. Null until an earlier one is known. */
    document,
    waiting: !opened,
  };
}
export type CookHere = ReturnType<typeof useCookHere>;
