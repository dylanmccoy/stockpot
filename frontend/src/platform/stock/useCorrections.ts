import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { RequestError, type Body, type Reply } from "../api";
import { useOnline, useVisible } from "../pages/useOnline";
import { useVisit } from "../pages/visit";
import { say } from "../parts/Toast";
import { useKept } from "../recipes/useKept";
import { sentence } from "../recipes/words";
import { tabToken } from "../signIn";
import { drawInPlace } from "../steadyPage";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "../usePanelRequest";
import type { Stock } from "./useStock";
import { baseUnit } from "./units";
import { changedWords, placeOf, undoneWords, type Place } from "./words";

type StockBody = Body<"platform_app__stock__Change">;
type PartBody = Body<"Recalibrate">;
type Keyed = { operation_id: string };
export type LevelWord = NonNullable<StockBody["presence"]>;
/** An amount that was typed, and the version of the balance it was typed for. */
export type Typed = Place & { value: string; version: number };
export type Exact = Place & {
  action: "recalibrate" | "add" | "remove";
  amount: string;
  /** Of a full package, to work out a part of it. */
  size: string;
  level: LevelWord | "";
  estimated: boolean;
  reason: string;
};
/** One request, exactly as it was first sent. */
export type Change = {
  food: string;
  name: string;
  /** What of the entries it saves. */
  saves:
    | { kind: "level"; value: LevelWord }
    | { kind: "typed"; key: string }
    | { kind: "exact" }
    | { kind: "undo"; of: string };
} & (
  | { path: "/stock/change"; body: StockBody & Keyed }
  | { path: "/stock/recalibrate-package"; body: PartBody & Keyed }
);
/** What this tab keeps of one food until it is saved or given up. */
export type Entry = {
  name: string;
  /** Sent, and not answered yet. Nothing else of the food is sent before it is settled. */
  change?: Change;
  /** A level that was chosen for stock that had changed. */
  level?: { value: LevelWord; version: number };
  typed?: Record<string, Typed>;
  exact?: { fields: Exact; version: number };
  /** What the server no longer had, as `seenAs` says it. Until that was read again, nobody can compare. */
  refused?: string;
};
type Entries = Record<string, Entry>;
const NONE: Entries = {};

/** One balance as it was at one version. */
export const seenAs = (place: Place, version: number) =>
  placeOf({ ...place, unit: baseUnit(place.unit) }) + " " + version;
const placeOfBody = ({ body }: Change): Place =>
  "presence" in body
    ? { unit: "presence", state: "", basis: "" }
    : {
        unit: body.unit ?? "",
        state: body.state ?? "",
        basis: body.basis ?? "",
      };

const isEmpty = ({ change, level, typed, exact }: Entry) =>
  !change && !level && !exact && !Object.keys(typed ?? {}).length;

/** The entries of one food after an edit. Nothing stays of a food without any. */
function edited(all: Entries, food: string, next: Partial<Entry>): Entries {
  const entry: Entry = {
    ...((all[food] as Entry | undefined) ?? { name: "" }),
    ...next,
  };
  const { [food]: _, ...others } = all;
  return isEmpty(entry) ? others : { ...others, [food]: entry };
}

/** The entries of a food without what this change saved. `version` is what it made of its balance. */
function saved(change: Change, all: Entries, version: number) {
  const { saves, food } = change;
  const entry = all[food] as Entry | undefined;
  if (!entry) return all;
  const next: Partial<Entry> = { change: undefined, refused: undefined };
  if (saves.kind === "level") next.level = undefined;
  if (saves.kind === "exact") {
    const fields = entry.exact?.fields;
    // A part of a package is sent without these, so they were not saved.
    const left =
      isPart(change) &&
      fields &&
      (fields.amount || fields.size || fields.reason || fields.estimated);
    next.exact = left ? { fields, version } : undefined;
  }
  if (saves.kind === "typed") {
    const { [saves.key]: _, ...typed } = entry.typed ?? {};
    next.typed = typed;
  }
  return edited(all, food, next);
}

/**
 * The entries of a food whose change was refused. The last press is what stays, also one that
 * filled nothing in, such as “None left”.
 */
function refusedIn(all: Entries, change: Change, conflict: boolean): Entries {
  const { food, body, saves } = change;
  const entry = all[food] as Entry | undefined;
  const { version } = body;
  const place = placeOfBody(change);
  const next: Partial<Entry> = { change: undefined };
  if (conflict && saves.kind !== "undo") next.refused = seenAs(place, version);
  if (saves.kind === "level") next.level = { value: saves.value, version };
  if (saves.kind === "typed")
    next.typed = {
      ...entry?.typed,
      [saves.key]: {
        ...place,
        value: String("amount" in body ? body.amount : ""),
        version,
      },
    };
  if (saves.kind === "exact" && !entry?.exact && !("fraction" in body))
    next.exact = {
      version,
      fields: {
        ...place,
        action: body.action as Exact["action"],
        amount: body.amount ?? "",
        size: "",
        level: body.presence ?? "",
        estimated: !!body.estimated,
        reason: body.reason ?? "",
      },
    };
  return edited(all, food, next);
}

/** Whether it sets a part of a package, which one press does without a field. */
const isPart = ({ body }: Change) => "fraction" in body;

export const NOT_UNDONE =
  "was not undone, because its stock was changed, counted or merged since. Set a new level or amount to put it right.";

/**
 * Changes to the stock of a food, and what a cook typed for one.
 *
 * - A change is kept in this tab before it is sent, with its key and the version it is for. While
 *   it has no answer, “Try again”, a new visit and a connection that returns send just that again.
 *   So it is never made twice, and never on stock that nobody saw.
 * - A change for old stock saves nothing. What was chosen stays, for the cook to compare.
 */
export function useCorrections(
  stock: Pick<Stock, "foods" | "again" | "confirm">,
  /** Told of each food whose stock is confirmed to be another. */
  onChanged: (foods: string[]) => void,
  /** Stands above everything on the page. See `drawInPlace`. */
  room: RefObject<HTMLElement | null>,
) {
  const { write } = usePanelRequest();
  const { stockPage } = useVisit();
  const owner = useRef(tabToken()).current;
  const online = useOnline();
  const visible = useVisible();
  const {
    shown: entries,
    latest,
    keep,
    change: update,
    refresh,
  } = useKept<Entries>("stock", NONE);
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<Record<string, string>>({});
  /** The key of what is on its way for each food. */
  const underWay = useRef(new Map<string, string>());
  const { again, confirm } = stock;
  const foods = useRef(stock.foods);
  foods.current = stock.foods;
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const edit = useCallback(
    (food: string, name: string, next: Partial<Entry>) =>
      update((all) => edited(all, food, { name, ...next })),
    [update],
  );
  const tell = useCallback(
    (food: string, words: string) =>
      setProblems(({ [food]: _, ...others }) =>
        words ? { ...others, [food]: words } : others,
      ),
    [],
  );

  const send = useCallback(
    async (change: Change) => {
      const { food, name, path, body, saves } = change;
      const keeps = () => latest()[food]?.change?.body.operation_id;
      // Another one of this food has to be settled first.
      if (keeps() && keeps() !== body.operation_id) {
        if (saves.kind === "undo")
          say(
            `${name} was not undone yet, because another change of it has no answer.`,
            () => void (stockPage.current?.send ?? send)(change),
          );
        return;
      }
      if (underWay.current.has(food)) return;
      const showSending = () => setSending(new Set(underWay.current.keys()));
      /** An undo leaves the pressed row of the history in place, whatever comes and goes above it. */
      const draw = (show: () => void) =>
        saves.kind === "undo" ? drawInPlace(show, room.current) : show();
      const ended = () => {
        if (underWay.current.get(food) !== body.operation_id) return;
        underWay.current.delete(food);
        draw(showSending);
      };
      underWay.current.set(food, body.operation_id);
      draw(() => {
        showSending();
        tell(food, "");
        update((all) => edited(all, food, { name, change }));
      });
      let reply: Reply<"StockChanged"> | null = null;
      try {
        await write<Reply<"StockChanged">>(path, "POST", body, (found) => {
          if (owner !== tabToken()) return;
          reply = found;
          // Another visit of the page sent the same and was answered. What is kept is newer.
          if (keeps() !== body.operation_id) return;
          // Also after the page was left.
          keep((all) => saved(change, all, found.version));
          const undo = newChange(
            { id: food, name },
            {
              action: "reverse",
              reverse_id: found.id,
              version: found.version,
              unit: found.unit,
              state: found.state,
              basis: found.basis,
            },
            { kind: "undo", of: found.id },
          );
          // Said here, and not after `write`, because this runs also once the page was left. It
          // stands above the page, so it moves nothing there.
          if (saves.kind === "undo") say(undoneWords(name));
          else
            say(
              changedWords(name, found),
              () => void (stockPage.current?.send ?? send)(undo),
            );
        });
        const found = reply as Reply<"StockChanged"> | null;
        if (!found) {
          // The page was left before the answer, or the server refused it after that.
          if (owner !== tabToken()) return;
          if (saves.kind === "undo" && !stockPage.current)
            say(
              `It is not certain that the change to ${name} was taken back. Stock says more.`,
            );
          return;
        }
        draw(() => {
          refresh();
          confirm({
            food,
            recorded: saves.kind !== "undo",
            balance: found,
          });
        });
        changed.current([food]);
        void again();
      } catch (e) {
        // Without an answer it stays as it is, to be sent again.
        if (!isFinal(e)) {
          if (e instanceof RequestError)
            draw(() => tell(food, sentence(errorText(e))));
          return;
        }
        if (keeps() !== body.operation_id) return;
        const conflict = whyRefused(e)?.code === "stock_changed";
        keep((all) => refusedIn(all, change, conflict));
        draw(refresh);
        // It has its answer, so the next press counts while the stock is read again.
        ended();
        if (saves.kind === "undo") say(`${name} ${NOT_UNDONE}`);
        // What the offers say of it can be as old as what was seen here.
        if (conflict) changed.current([food]);
        // Its stock or its tracking can be another by now.
        await again();
        if (owner !== tabToken()) return;
        if (conflict && isPart(change) && !latest()[food]?.exact)
          say(
            `Nothing was saved for ${name}, because its stock was changed meanwhile.`,
          );
        if (saves.kind === "undo" || conflict || underWay.current.has(food))
          return;
        const mode = foods.current?.find(({ id }) => id === food)?.mode;
        const sentFor =
          placeOfBody(change).unit === "presence" ? "presence" : "quantity";
        tell(
          food,
          mode && mode !== sentFor
            ? "Nothing was saved, because it is tracked another way now."
            : sentence(errorText(e)),
        );
      } finally {
        ended();
        if (stockPage.current && stockPage.current.send !== send)
          stockPage.current.look([food]);
      }
    },
    [
      write,
      latest,
      keep,
      update,
      refresh,
      tell,
      confirm,
      again,
      owner,
      stockPage,
      room,
    ],
  );

  useEffect(() => {
    const page = {
      send,
      look: (foods: string[]) => {
        refresh();
        void again();
        changed.current(foods);
      },
    };
    stockPage.current = page;
    return () => {
      if (stockPage.current === page) stockPage.current = null;
    };
  }, [send, refresh, again, stockPage]);

  const here = online && visible;
  useEffect(() => {
    if (!here) return;
    // `drawInPlace` cannot draw inside an effect.
    queueMicrotask(() => {
      for (const { change } of Object.values(latest()))
        if (change) void send(change);
    });
  }, [here, latest, send]);

  return useMemo(
    () => ({ entries, sending, problems, send, edit, tell }),
    [entries, sending, problems, send, edit, tell],
  );
}
export type Corrections = ReturnType<typeof useCorrections>;

type Named = { id: string; name: string };
/** A change of stock with a key of its own. */
export const newChange = (
  { id, name }: Named,
  body: Omit<StockBody, "food_id">,
  saves: Change["saves"],
): Change => ({
  food: id,
  name,
  path: "/stock/change",
  body: { operation_id: crypto.randomUUID(), food_id: id, ...body },
  saves,
});
/** A part of a package whose size is remembered, with a key of its own. */
export const newPart = (
  { id, name }: Named,
  body: Omit<PartBody, "food_id">,
): Change => ({
  food: id,
  name,
  path: "/stock/recalibrate-package",
  body: { operation_id: crypto.randomUUID(), food_id: id, ...body },
  saves: { kind: "exact" },
});
