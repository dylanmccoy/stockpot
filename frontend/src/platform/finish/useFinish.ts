import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Reply } from "../api";
import { partName, pageOf, type ReadCook } from "../cooking/cooks";
import { urlOf } from "../cooking/presses";
import { useCooking } from "../cooking/useCooking";
import { sameValue } from "../draftMerge";
import { useGo, useInside } from "../pages/address";
import { useLoad } from "../pages/useLoad";
import { say } from "../parts/Toast";
import { useKept } from "../recipes/useKept";
import { sentence } from "../recipes/words";
import { drawInPlace, focusInPlace, usePastLimit } from "../steadyPage";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import {
  about,
  answersOf,
  doneWith,
  follow,
  movedAmounts,
  NOTHING,
  notIn,
  withoutKept,
  WHOLE,
  type Answers,
  type Review,
} from "./answers";
import { answersAt, sentAt, stayedAt, type Sent, type Stayed } from "./kept";
import { useUndoCook } from "./UndoCooks";
import { dayOf, failedWords, savedWords, type CookRecord } from "./words";

type FinishedCook = Reply<"FinishedCook">;
/** What leaves stock, as far as this page knows. */
export type Amounts =
  /** While it loads or when that failed, the last review stays on screen. */
  | { state: "loading" | "none"; review: Review | null; error: "" }
  | { state: "failed"; review: Review | null; error: string }
  | { state: "ready"; review: Review; error: "" };
/** A Done that turned out to be saved with other answers than there are now. */
export type Told = {
  recordId: string;
  whole: boolean;
  saved: string;
  not: string[];
};
/**
 * What stands below the faces. `held` is not shown yet. `whole` came together with the review. `behind`
 * was shown without one, so from then on the foods stand behind a row.
 */
export type Below = "held" | "whole" | "behind";
const isAway = (before: number | null, now: number | null) =>
  before !== null && now !== null && Math.abs(before - now) >= 1;
const idsOf = (foods: Review["foods"]) => foods.map(({ id }) => id);
const LOADING = { state: "loading", review: null, error: "" } as const;
/** How long a press may still be aimed at what stood there before. */
const MOVED_MS = 1000;
/** Someone who changes stock all the time must not keep this device busy. */
const TRIES = 3;
export const UNSURE =
  "No answer came, so this cook may not be saved. Press Done again to make sure.";

/**
 * One cook on its finish page: the answers this tab keeps, what leaves stock with them, and Done.
 *
 * - A Done goes out with the review that is on screen. If stock changed since, it asks for a new
 *   review and sends the answers again by itself, but only if every line takes the same (U12-D4).
 * - A Done without an answer stays in the tab as it was sent. The next one asks first what became of
 *   the cook, and sends the same request again if it may have arrived. The server answers both with
 *   one record, so nothing is recorded twice.
 * - What stands below the faces waits for the first review, for 2 seconds at most (`below`). After
 *   that the foods come behind a row that keeps its height, so nothing moves under a finger.
 * - A later review can still change what is on screen. `room` stands above it all, so that the
 *   control last used stays in place (`drawInPlace`). If Done or the foods moved all the same, no
 *   press on them counts for a second (`moved`).
 */
export function useFinish(id: string, room: RefObject<HTMLElement | null>) {
  const { cooks, look, now } = useCooking();
  const { read, write, run, busy } = usePanelRequest();
  const { write: askFor } = usePanelRequest();
  const go = useGo();
  const { leave } = useInside();
  const undo = useUndoCook();
  const url = urlOf(id);
  const answered = useKept<Answers | null>(answersAt(id), null);
  const {
    shown: sent,
    latest: latestSent,
    change: changeSent,
  } = useKept<Sent[]>(sentAt(id), []);
  const { shown: stayed } = useKept<Stayed>(stayedAt(id), []);
  const [amounts, setAmounts] = useState<Amounts>(LOADING);
  /** The foods that can be pressed now, if any. */
  const foodsOnScreen = useRef<Review["foods"] | null>(null);
  foodsOnScreen.current = amounts.review?.foods ?? null;
  /** What someone has to read before the next Done. */
  const [notice, setNotice] = useState<string[]>([]);
  const [told, setTold] = useState<Told | null>(null);

  const doneButton = useRef<HTMLButtonElement>(null);
  /** The row that says how far the amounts are. It is there once what stands below the faces is. */
  const stockRow = useRef<HTMLDetailsElement>(null);
  /** For what leaves the page while it has the focus. */
  const focusStock = useCallback(
    () => focusInPlace(stockRow.current?.querySelector("summary")),
    [],
  );
  /** Where Done was on the screen when the last review was asked for. */
  const doneBefore = useRef<number | null>(null);
  /** Foods that were not there before cannot have been aimed at. */
  const [moved, setMoved] = useState<{ foods: boolean } | null>(null);
  useEffect(() => {
    if (!moved) return;
    // One that moved again since starts anew.
    const end = () => setMoved((now) => (now === moved ? null : now));
    const over = window.setTimeout(end, MOVED_MS);
    return () => window.clearTimeout(over);
  }, [moved]);
  const placeOfDone = useCallback(
    () => doneButton.current?.getBoundingClientRect().top ?? null,
    [],
  );
  /** Draws what became of a review, or of a Done. */
  const draw = useCallback(
    (act: () => void, foods?: Review["foods"]) => {
      const top = () => room.current?.getBoundingClientRect().bottom ?? null;
      const [asked, done, page] = [doneBefore.current, placeOfDone(), top()];
      // Until the next review is asked for, someone can scroll.
      doneBefore.current = null;
      const shown = foodsOnScreen.current;
      drawInPlace(act, room.current);
      const now = placeOfDone();
      const others =
        !!foods && !!shown && !sameValue(idsOf(shown), idsOf(foods));
      // To keep one control in place the page can have scrolled, which moves the others.
      if (
        others ||
        (now !== null &&
          (isAway(asked, now) || isAway(done, now) || isAway(page, top())))
      )
        setMoved({ foods: !!shown });
    },
    [placeOfDone, room],
  );

  const cook = useLoad(async (by) => {
    const found = await by<ReadCook>(url);
    if (!found || !found.answers || found.state !== "active")
      return found && { ...found, before: null };
    // The answers name no foods and no units. The record that was taken back does.
    const from = found.snapshot.undone_record_id!;
    const record = await by<CookRecord>(
      "/cook-records/meals/" + encodeURIComponent(from),
    );
    return (
      record && {
        ...found,
        before: answersOf(found.answers, found.asked, record),
      }
    );
  });
  const { data, again } = cook;
  // The list is asked every few seconds, so it tells first what another device did.
  const listed = cooks && (cooks.find((each) => each.id === id)?.version ?? 0);
  const known = data && (data.state === "active" ? data.version : 0);
  const differs = useRef<number | null>(null);
  useEffect(() => {
    if (listed === null || known === null || listed === known) return;
    // Each version is asked about once. A cook that just started is not in the list yet.
    if (differs.current === listed) return;
    differs.current = listed;
    void again();
  }, [listed, known, again]);

  const answers = answered.shown ?? data?.before ?? NOTHING;
  const before = useRef<Answers | null>(null);
  before.current = data?.before ?? null;
  const { latest: stored, change: store } = answered;
  const latest = useCallback(
    () => stored() ?? before.current ?? NOTHING,
    [stored],
  );
  // What an Undo brought back stays here too, for when somebody ends this cook.
  useEffect(() => {
    if (data?.before) store((now) => now ?? data.before);
  }, [data, store]);
  const change = useCallback(
    (next: (now: Answers) => Answers) => store(() => next(latest())),
    [store, latest],
  );

  const { parts, names, open, recorded } = useMemo(() => {
    const parts = data?.parts ?? [];
    return {
      parts,
      names: Object.fromEntries(
        parts.map((part) => [part.scope_id, partName(parts, part)]),
      ),
      open: parts.filter((part) => !part.recorded).map((part) => part.scope_id),
      recorded: parts
        .filter((part) => part.recorded)
        .map((part) => part.scope_id),
    };
  }, [data]);
  const nameOf = useCallback(
    (scope: string) => names[scope] ?? "A dish",
    [names],
  );
  const today = dayOf(now());
  const active = data?.state === "active";
  const chosen = useMemo(
    () => open.filter((scope) => !answers.left.includes(scope)),
    [open, answers.left],
  );
  /** Whether this Done finishes a saved meal, so that its leftovers can be of all of it. */
  const whole = !!data?.snapshot.meal && chosen.length === open.length;

  // --- What leaves stock ------------------------------------------------------------------------

  const turn = useRef(0);
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const review = useRef<Review | null>(null);
  /**
   * A new review of these dishes. Null when a later one is asked for, or nothing is left. One after
   * the other, because the server keeps only the last one of each person.
   */
  const ask = useCallback(
    (scopes: string[], version: number): Promise<Review | null> => {
      const mine = ++turn.current;
      const send = async (from: number): Promise<Review | null> => {
        if (mine !== turn.current) return null;
        try {
          return await askFor<Review>(url + "/cook-reviews", "POST", {
            // A new one each time, or stock from before would be shown again.
            ...{ operation_id: crypto.randomUUID(), version: from },
            scope_ids: scopes,
          });
        } catch (e) {
          const why = whyRefused(e);
          if (why?.code === "cook_session_changed" && why.version! > from)
            return send(why.version!);
          throw e;
        }
      };
      const next = last.current.then(() => send(version));
      last.current = next.catch(() => null);
      return next.then((found) => (mine === turn.current ? found : null));
    },
    [askFor, url],
  );
  /**
   * Shows a review with the answers that still fit it and with what someone has to read, which
   * `words` makes of what became of the answers. Says whether there was any.
   */
  const show = useCallback(
    (found: Review, words = (said: string[]) => said) => {
      review.current = found;
      const { answers, said } = follow(latest(), found);
      const toRead = words(said);
      draw(() => {
        if (answers !== latest()) change(() => answers);
        setAmounts({ state: "ready", review: found, error: "" });
        // It stands above Done, so it belongs to what moves.
        if (toRead.length) setNotice(toRead);
      }, found.foods);
      return !!toRead.length;
    },
    [latest, change, draw],
  );
  const wanted = active ? JSON.stringify(chosen) : null;
  const version = useRef(1);
  version.current = data?.version ?? 1;
  const loadAmounts = useCallback(async () => {
    if (wanted === null) return;
    const scopes = JSON.parse(wanted) as string[];
    review.current = null;
    doneBefore.current = placeOfDone();
    if (!scopes.length) {
      turn.current++;
      return setAmounts({ state: "none", review: null, error: "" });
    }
    setAmounts(({ review }) => ({ ...LOADING, review }));
    const mine = turn.current + 1;
    try {
      const found = await ask(scopes, version.current);
      if (!found) return;
      show(found);
    } catch (e) {
      if (mine !== turn.current) return;
      const error = failedWords(e);
      // Someone can be typing in its list.
      draw(() =>
        setAmounts(({ review }) => ({ state: "failed", review, error })),
      );
      // It has ended, or someone finished a dish of it.
      if (isFinal(e)) void again();
    }
  }, [wanted, ask, show, again, draw, placeOfDone]);
  useEffect(() => void loadAmounts(), [loadAmounts]);

  const [below, setBelow] = useState<Below>("held");
  const late = usePastLimit(active && below === "held");
  if (active) {
    if (below === "held" && (amounts.state !== "loading" || late))
      setBelow(amounts.review ? "whole" : "behind");
    else if (below === "whole" && !amounts.review) setBelow("behind");
  }

  // --- Done -------------------------------------------------------------------------------------

  /** Does what follows a Done that is saved, also once this page is left. */
  const saved = (made: FinishedCook, request: Sent, repeated: boolean) => {
    const { cook_record: record } = made;
    const all = made.state === "completed";
    const is = (scope: string) =>
      scope === WHOLE ? all : request.scopes.includes(scope);
    const mine = about(latest(), is, (food) => request.foods.includes(food));
    // Something can have been answered after that Done went out.
    const not = notIn(request.answers, mine, nameOf, today);
    changeSent((each) =>
      each.filter(
        ({ body }) => body.operation_id !== request.body.operation_id,
      ),
    );
    if (all) store(() => null);
    else
      change((now) => ({
        ...about(
          now,
          // Leftovers of the whole meal wait for the Done that ends it.
          (scope) => !request.scopes.includes(scope),
          (food) => !request.foods.includes(food),
        ),
        left: [],
      }));
    const rest = open.filter((scope) => !request.scopes.includes(scope));
    const words = savedWords(record, names, all ? [] : rest.map(nameOf), today);
    if (repeated && not.length)
      setTold({ recordId: record.id, whole: all, saved: words, not });
    // The server takes back no cook that has more than one record.
    else if (all && record.scopes.length === parts.length)
      say(words, () => void undo(record.id));
    else say(words);
    return repeated && !!not.length;
  };
  /** Sends one Done. A refusal is returned, and no answer at all leaves it in the tab. */
  const send = async (
    request: Sent,
    repeated: boolean,
  ): Promise<
    { made: FinishedCook; stays: boolean } | { why: unknown } | null
  > => {
    let stays = false;
    try {
      const made = await write<FinishedCook>(
        url + "/complete",
        "POST",
        request.body,
        (reply) => {
          stays = saved(reply, request, repeated);
        },
      );
      return made && { made, stays };
    } catch (e) {
      if (!isFinal(e)) throw e;
      changeSent((all) =>
        all.filter(
          ({ body }) => body.operation_id !== request.body.operation_id,
        ),
      );
      return { why: e };
    }
  };
  const isRecorded = (found: ReadCook, { scopes }: Sent) =>
    found.state !== "active" ||
    found.parts.some((part) => part.recorded && scopes.includes(part.scope_id));
  /**
   * Finds out whose Done it was that ended the cook, by sending the ones of this tab without an
   * answer again. Gives the one that was saved, if any.
   */
  const settle = async (found: ReadCook) => {
    for (const request of latestSent()) {
      if (found.undone) {
        // The server would still say that it was saved.
        changeSent(() => []);
        return null;
      }
      if (!isRecorded(found, request)) continue;
      const answer = await send(request, true);
      if (!answer || "made" in answer) return answer;
    }
    return null;
  };
  const settling = useRef(false);
  const settleNow = useRef(settle);
  settleNow.current = settle;
  /** A Done of this tab is not settled, and the cook shows that some Done has arrived. */
  const checking = !!data && sent.some((request) => isRecorded(data, request));
  const [lost, setLost] = useState("");
  const check = useCallback(
    (found: ReadCook) =>
      run(async () => {
        if (settling.current) return;
        settling.current = true;
        setLost("");
        try {
          await settleNow.current(found);
          await Promise.all([again(), look()]);
        } catch (e) {
          setLost(failedWords(e));
        } finally {
          settling.current = false;
        }
      }),
    [run, again, look],
  );
  useEffect(() => {
    if (checking && !busy && !lost && data) void check(data);
  }, [checking, busy, lost, data, check]);

  /** Where to go once it is saved. */
  const after = async (made: FinishedCook, stays: boolean) => {
    if (stays) return void (await Promise.all([again(), look()]));
    void look();
    if (made.state === "completed") go("/meals", { replace: true });
    else leave(pageOf({ id }));
  };
  const makeRequest = (from: Review): Sent => {
    const scopes = from.scopes.map(({ scope_id }) => scope_id);
    const foods = from.foods.map((food) => food.id);
    return {
      body: {
        ...doneWith(from, latest(), whole),
        // Its review says what it is about, so any version will do.
        ...{ operation_id: crypto.randomUUID(), version: 1 },
      },
      ...{ scopes, foods },
      answers: about(
        latest(),
        (scope) => (scope === WHOLE ? whole : scopes.includes(scope)),
        (food) => foods.includes(food),
      ),
    };
  };
  /** Says why nothing is saved, above Done. */
  const tell = (words: string) => draw(() => setNotice([words]));
  const done = () =>
    run(async () => {
      setNotice([]);
      setTold(null);
      if (!navigator.onLine)
        return tell(
          "There is no connection, so nothing was sent. Your answers stay here.",
        );
      try {
        const earlier = latestSent().slice(-1)[0] as Sent | undefined;
        let request: Sent | null = null;
        if (earlier) {
          const found = await read<ReadCook>(url);
          if (!found) return;
          if (isRecorded(found, earlier)) {
            const answer = await settle(found);
            if (answer && "made" in answer)
              return await after(answer.made, answer.stays);
            // Somebody else has ended it.
            return void (await Promise.all([again(), look()]));
          }
          // With other answers, only a new request says what is meant now.
          const same = sameValue(
            earlier.answers,
            makeRequest(review.current!).answers,
          );
          if (same) request = earlier;
        }
        for (let tries = 0; tries < TRIES; tries++) {
          const shown = review.current;
          if (!shown) return;
          const repeated: boolean = request === earlier && !!earlier;
          const next: Sent = request ?? makeRequest(shown);
          request = null;
          // Before it goes, because the page can close while it is on its way.
          if (!repeated) changeSent((all) => [...all, next]);
          const answer = await send(next, repeated);
          if (!answer) return;
          if ("made" in answer) return await after(answer.made, answer.stays);
          const why = whyRefused(answer.why);
          // This one was about a review that is no longer on screen.
          if (next.body.review_id !== shown.id) continue;
          if (why?.code === "already_closed" || why?.code === "not_found") {
            const found = await read<ReadCook>(url);
            if (!found) return;
            const settled = await settle(found);
            if (settled && "made" in settled)
              return await after(settled.made, settled.stays);
            if (isRecorded(found, next))
              return void (await Promise.all([again(), look()]));
          }
          const said: string[] = [];
          const refusedFood =
            why?.food_id !== undefined || why?.name !== undefined;
          if (refusedFood) {
            change((all) => withoutKept(all, why));
            said.push(sentence(why.message));
          } else if (!["stock_changed", "not_found"].includes(why?.code ?? ""))
            throw answer.why;
          const fresh = await ask(
            shown.scopes.map(({ scope_id }) => scope_id),
            version.current,
          );
          if (!fresh) return;
          said.push(...movedAmounts(shown, fresh, latest(), nameOf));
          const toRead = show(fresh, (more) =>
            said.length || more.length
              ? [
                  "Nothing is saved yet. Look at this and press Done again.",
                  ...said,
                  ...more,
                ]
              : [],
          );
          if (toRead) return;
        }
        tell(
          "Stock keeps changing, so nothing is saved yet. Press Done again.",
        );
      } catch (e) {
        // One that got no answer stays in the tab, and the page says that it may be saved.
        if (isFinal(e) || !latestSent().length)
          tell("Nothing is saved yet. " + failedWords(e));
      }
    });

  return {
    ...{ cook, answers, change, amounts, loadAmounts, parts, names, nameOf },
    ...{ open, recorded, chosen, whole, today, stayed, notice, told, done },
    ...{ below, doneButton, stockRow, focusStock },
    /** What can be pressed has just come to stand elsewhere. */
    moved,
    /** Done is on its way. */
    busy,
    /** It is not known yet whose Done ended this cook. `lost` says why. */
    checking,
    lost,
    checkAgain: () => data && void check(data),
    /** An earlier Done got no answer. */
    unsure: !!sent.length,
  };
}
