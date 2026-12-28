import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useLocation } from "react-router-dom";
import { RequestError, type Body, type Reply } from "../api";
import { sameValue } from "../draftMerge";
import { useOnline, useVisible } from "../pages/useOnline";
import { useVisit } from "../pages/visit";
import { say } from "../parts/Toast";
import { keepEqual } from "../recipes/useImports";
import { useKept } from "../recipes/useKept";
import { drawInPlace } from "../steadyPage";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
  WroteContext,
} from "../usePanelRequest";
import { usePoll } from "../usePoll";
import {
  isTicked,
  lineName,
  linesOf,
  listed,
  sameToBuy,
  things,
  titleOf,
  type Item,
  type ShownItem,
} from "./lines";
import {
  addedText,
  beingRemoved,
  changedText,
  isAfter,
  listedText,
  removedText,
  renumber,
  requestOf,
  shownItems,
  takenOffText,
  type Ask,
  type Bought,
  type Dish,
  type NewItem,
  type Waiting,
} from "./waiting";

type List = Reply<"ShoppingList">;
type PutInStock = Reply<"PutInStock">;
/** An item that stayed on the list when its line was put in stock. */
export type LeftItem = {
  item: ShownItem;
  problem: PutInStock["left_items"][number]["problem"];
};
/** Told of a refusal. Returns false if it has nowhere to show it, and then a message says it. */
type OnRefused = (why: string) => boolean | void;

export type Shopping = {
  /** Null until the first answer. */
  items: ShownItem[] | null;
  bought: Item[];
  boughtTruncated: boolean;
  /** Why the last read failed. What was there stays. */
  problem: string;
  /** What has no answer yet, in order. */
  waiting: Waiting[];
  /** What stayed on the list at the last “Put in stock”. */
  left: LeftItem[];
  forgetLeft: (which: LeftItem["problem"]) => void;
  /** Reads the list again. Whoever writes to it with `usePanelRequest` need not call this. */
  look: () => Promise<void>;
  /** Keeps the list up to date while a page shows it. `room` is for `drawInPlace`. */
  follow: (room: RefObject<HTMLElement | null>) => () => void;
  /** Puts things on the list and says so, with Undo. */
  add: (items: NewItem[], onRefused?: OnRefused) => void;
  /** Adds what these lack. `about` names the plan or meal, to find it in `waiting` again. */
  addRecipes: (about: string, dishes: Dish[], onRefused?: OnRefused) => void;
  tick: (items: ShownItem[], on: boolean) => void;
  /** `bought` says how much, for an item whose own amount cannot be counted. */
  putInStock: (
    items: Item[],
    bought?: Record<string, Bought>,
    onRefused?: OnRefused,
  ) => void;
  /** Takes one item off for good. It is gone from `items` at once, and comes back if that is refused. */
  remove: (item: Item) => void;
  /** What `remove` was asked for and has no answer to yet, by its ID. */
  leaving: ReadonlySet<string>;
  /** What this tab took off the list, by its ID. Nobody else did, so its edit goes without a word. */
  removed: ReadonlySet<string>;
  /** Takes a whole purchase back. `onRefused` hears only that it is still bought. */
  giveBack: (purchase: string, onRefused?: OnRefused) => void;
};

export const ShoppingContext = createContext<Shopping | null>(null);
/** The household's list, and everything this tab does to it. */
export function useShoppingList() {
  const shopping = useContext(ShoppingContext);
  if (!shopping) throw new Error("The list needs a ShoppingListProvider");
  return shopping;
}

/** How many lines are still to buy, or null while nobody knows. */
export function useLeftToBuy() {
  const { items } = useShoppingList();
  return items && linesOf(items).filter((line) => !isTicked(line)).length;
}

const NOTHING: Waiting[] = [];
const NONE: ReadonlySet<string> = new Set();
/** The writes that can change the list. Done in cooking adds what ran out. */
const CHANGES_LIST =
  /^\/shopping-list|^\/cook-sessions\/[^/]+\/complete$|^\/cook-records\/meals\/[^/]+\/undo$/;

/**
 * Reads the list once for the page and the menu, and sends what this tab asks of it.
 *
 * - Each request is kept in this tab before it is sent, and goes once the server has answered. They
 *   are sent in order. One without an answer is sent again with the same key after the next read
 *   that works, with the next press and after a reload.
 * - What the screen shows is the server's list with what still waits on top. A read that began
 *   before a change of this tab is older than the screen, so it is dropped.
 */
export function ShoppingListProvider({ children }: { children: ReactNode }) {
  const { read, write } = usePanelRequest();
  const { looks } = useVisit();
  const { key: at } = useLocation();
  const online = useOnline();
  const visible = useVisible();
  const {
    shown: waiting,
    latest,
    keep,
    change,
    refresh,
  } = useKept("shopping", NOTHING);
  const [list, setList] = useState<List | null>(null);
  const [problem, setProblem] = useState("");
  const [left, setLeft] = useState<PutInStock["left_items"]>([]);
  const [removed, setRemoved] = useState(NONE);
  const [following, setFollowing] = useState(false);
  const room = useRef<RefObject<HTMLElement | null> | null>(null);
  const known = useRef(list);
  const changes = useRef(0);
  const turn = useRef(0);
  const refusals = useRef(new Map<string, OnRefused>());
  /** What was not sent yet. Everything else that waits can have been done already. */
  const unsent = useRef(new Set<string>());

  /** Draws what nobody pressed for right now, so nothing moves under a finger. */
  const draw = useCallback((show: () => void) => {
    if (room.current) drawInPlace(show, room.current.current);
    else show();
  }, []);
  const show = useCallback(
    (next: List) => {
      const before = known.current;
      const id = (item: Item) => item.id;
      const after = before
        ? {
            ...next,
            items: keepEqual(before.items, next.items, id),
            bought_items: keepEqual(before.bought_items, next.bought_items, id),
          }
        : next;
      if (before && sameValue(before, after)) return;
      known.current = after;
      draw(() => setList(after));
    },
    [draw],
  );
  const told = useRef("");
  /** Says above the list why it could not be read, or no more. */
  const tell = useCallback(
    (why: string) => {
      if (why === told.current) return;
      told.current = why;
      draw(() => setProblem(why));
    },
    [draw],
  );
  /** Puts in what the server answered to a request of this tab. */
  const patch = useCallback((next: (now: List) => Partial<List>) => {
    changes.current++;
    const now = known.current;
    if (!now) return;
    known.current = { ...now, ...next(now) };
    setList(known.current);
  }, []);

  /** A purchase that is known to be taken back has no button from then on, also before the next read. */
  const unbuy = useCallback(
    (purchase: string) =>
      patch(({ bought_items }) => ({
        bought_items: bought_items.filter(
          (item) => item.received_purchase_id !== purchase,
        ),
      })),
    [patch],
  );

  /** Null for an answer that is no list, which would break every page and not only this one. */
  const readList = useCallback(
    async (signal?: AbortSignal) => {
      const next = await read<List>("/shopping-list", undefined, signal);
      return next?.items ? next : null;
    },
    [read],
  );
  const resend = useRef<() => void>(() => undefined);
  const look = useCallback(async () => {
    const mine = ++turn.current;
    for (;;) {
      const since = changes.current;
      try {
        const next = await readList();
        if (!next || mine !== turn.current) return;
        if (since !== changes.current) continue;
        show(next);
        tell("");
        resend.current();
      } catch (e) {
        if (mine !== turn.current) return;
        tell(errorText(e));
      }
      return;
    }
  }, [readList, show, tell]);

  /** Says why something was refused, where it was pressed or else in a message. */
  const refused = useCallback((id: string, why: string, about = "") => {
    const tell = refusals.current.get(id);
    refusals.current.delete(id);
    if (!tell || tell(why) === false) say(about + why);
  }, []);
  const undoOf = useRef<(ask: Ask) => void>(() => undefined);

  /** Shows what a request did. */
  const settle = useCallback(
    (sent: Waiting, reply: unknown, replayed: boolean) => {
      refusals.current.delete(sent.id);
      const undo = (ask: Ask) => () => undoOf.current(ask);
      switch (sent.kind) {
        case "add": {
          const { items } = reply as Reply<"ListedItems">;
          const ids = new Set(items.map(({ id }) => id));
          // An answer that got lost before is old by now, and what it added can be gone.
          if (replayed) changes.current++;
          else
            patch((now) => ({
              items: [...now.items.filter(({ id }) => !ids.has(id)), ...items],
            }));
          const named = items.map((item) => ({
            ...{ id: item.id, version: item.version, title: titleOf([item]) },
            key: crypto.randomUUID(),
          }));
          say(
            listedText(items),
            undo({ kind: "takeOff", left: named, said: [] }),
          );
          return;
        }
        case "tick": {
          const { items } = reply as Reply<"ListedItems">;
          const now = new Map(items.map((item) => [item.id, item]));
          patch(({ items }) => ({
            items: items.map((item) => {
              const next = now.get(item.id);
              return next && next.version > item.version ? next : item;
            }),
          }));
          return;
        }
        case "receive": {
          const { received_purchase_id, bought_items, left_items } =
            reply as PutInStock;
          const ids = new Set(bought_items.map(({ id }) => id));
          const asked = new Set(sent.items.map(({ id }) => id));
          const others = (known.current?.items ?? []).filter(
            ({ id }) => !asked.has(id),
          );
          patch((now) => ({
            items: now.items.filter(({ id }) => !ids.has(id)),
            bought_items: [
              ...[...bought_items].reverse(),
              ...now.bought_items.filter(({ id }) => !ids.has(id)),
            ],
          }));
          setLeft((before) => [
            // An amount is asked for again with the next press.
            ...before.filter(
              ({ id, problem }) => !asked.has(id) && problem === "needs_count",
            ),
            ...left_items,
          ]);
          if (!received_purchase_id) return;
          const lines = linesOf(
            [...sent.items, ...others].map((item) => ({
              ...item,
              ticked: ids.has(item.id),
            })),
          );
          const whole = lines.filter(isTicked).length;
          const parts = lines.filter(
            (line) =>
              !isTicked(line) && line.items.some(({ ticked }) => ticked),
          );
          say(
            [
              whole ? "Bought " + things(whole) : "Bought a part",
              ...parts.map(
                (line) => `Part of the ${lineName(line)} is still on the list`,
              ),
            ].join(". "),
            undo({ kind: "return", purchase: received_purchase_id }),
          );
          return;
        }
        case "return": {
          const { items } = reply as Reply<"ListedItems">;
          unbuy(sent.purchase);
          say(
            things(linesOf(items.map((i) => ({ ...i, ticked: true }))).length) +
              " back on the list",
          );
          void look();
          return;
        }
        case "recipes": {
          const { items } = reply as Reply<"AddedToList">;
          changes.current++;
          say(
            addedText(sent.dishes, items),
            items.some(({ result }) => result !== "kept")
              ? undo({ kind: "undoRecipes", add: sent.id })
              : undefined,
          );
          void look();
          return;
        }
        case "undoRecipes":
          changes.current++;
          say("The shopping list is as it was before");
          void look();
      }
    },
    [patch, unbuy, look],
  );

  /** What to do once the server refused. Returns what to ask instead, or null. */
  const refuse = useCallback(
    async (sent: Waiting, e: unknown): Promise<Ask | null> => {
      const why = whyRefused(e);
      const moved =
        !!why &&
        (why.stale || ["already_bought", "not_found"].includes(why.code));
      if ((sent.kind === "tick" || sent.kind === "receive") && moved) {
        const now = await readList();
        if (!now) return null;
        changes.current++;
        show(now);
        const open = new Map(now.items.map((item) => [item.id, item]));
        const items = sent.items.flatMap((item) => open.get(item.id) ?? []);
        if (sent.kind === "tick") {
          const { on, again } = sent;
          const same =
            items.length === sent.items.length &&
            items.every((item, i) => sameToBuy(item, sent.items[i]));
          const asAsked = items.every(
            (item) => (item.ticked_by !== null) === on,
          );
          if (same && asAsked) return null;
          if (same && !again) return { kind: "tick", on, items, again: true };
          // A later press on it decides, and says what there is to say.
          const pressed = latest().some(
            (each) =>
              each.kind === "tick" &&
              each.id !== sent.id &&
              each.items.some(({ id }) =>
                sent.items.some((item) => item.id === id),
              ),
          );
          if (pressed) return null;
          say(
            [
              changedText(sent.items, now),
              !asAsked &&
                (on
                  ? "Tick it again if you have that much."
                  : "Press it again to untick it."),
            ]
              .filter(Boolean)
              .join(" "),
          );
          return null;
        }
        refused(
          sent.id,
          "Nothing was bought. " +
            (changedText(sent.items, now) || errorText(e)),
        );
        return null;
      }
      if (sent.kind === "return") {
        // Somebody else took it back, so it is not bought any more.
        if (why?.code === "not_found") {
          refusals.current.delete(sent.id);
          draw(() => unbuy(sent.purchase));
        }
        void look();
      }
      const { recipe_id } = (
        e instanceof RequestError && e.detail ? e.detail : {}
      ) as { recipe_id?: string };
      const dish =
        sent.kind === "recipes" &&
        sent.dishes.find((each) => each.sent.recipe_id === recipe_id);
      refused(
        sent.id,
        (dish ? dish.title + ": " : "") + errorText(e),
        sent.kind === "add"
          ? `“${listed(sent.items.map(({ name }) => name))}” was not added. `
          : "",
      );
      return null;
    },
    [readList, show, look, latest, refused, draw, unbuy],
  );

  const without = useCallback(
    (id: string) => keep((all) => all.filter((each) => each.id !== id)),
    [keep],
  );
  /** Takes things off one after the other, and keeps how far it came. */
  const takeOff = useCallback(
    async (sent: Waiting & { kind: "takeOff" }) => {
      let { left, said } = sent;
      const isGone = ({ end }: (typeof said)[number]) =>
        end === "taken" || end === "gone";
      /** Before the item can leave the list, so its edit is never taken for one that somebody else ended. */
      const drop = () =>
        setRemoved(
          (now) =>
            new Set([...now, ...said.filter(isGone).map(({ id }) => id)]),
        );
      while (left.length) {
        const [{ id, version, title, key }, ...rest] = left;
        let end: (typeof said)[number]["end"] = "taken";
        try {
          const body: Body<"Versioned"> = { version };
          const reply = await write("/shopping-list/items/" + id, "DELETE", {
            operation_id: key,
            ...body,
          });
          if (!reply) return false;
        } catch (e) {
          if (!isFinal(e)) throw e;
          const code = whyRefused(e)?.code;
          end =
            code === "not_found"
              ? "gone"
              : code === "already_bought"
                ? "bought"
                : code === "shopping_item_changed"
                  ? "changed"
                  : "refused";
        }
        left = rest;
        said = [...said, { id, title, end }];
        const now = { left, said };
        keep((all) =>
          all.map((each) =>
            each.id === sent.id && each.kind === "takeOff"
              ? { ...each, ...now }
              : each,
          ),
        );
        if (isGone(said[said.length - 1]))
          draw(() => {
            drop();
            patch(({ items }) => ({
              items: items.filter((item) => item.id !== id),
            }));
            refresh();
          });
      }
      // Also what was answered before a reload.
      drop();
      without(sent.id);
      say(sent.removed ? removedText(said[0]) : takenOffText(said));
      if (said.some(({ end }) => end !== "taken")) void look();
      return true;
    },
    [write, keep, draw, patch, refresh, without, look],
  );

  /** Sends one, and says how that ended. */
  const attempt = useCallback(
    async (
      next: Waiting,
    ): Promise<"answered" | "nobody" | "cut off" | "no"> => {
      const replayed = !unsent.current.delete(next.id);
      try {
        if (next.kind === "takeOff")
          return (await takeOff(next)) ? "answered" : "nobody";
        const [path, body] = requestOf(next);
        const reply = await write<object>(
          path,
          "POST",
          { operation_id: next.id, ...body },
          () => without(next.id),
        );
        // The person changed, so nobody here asks for the answer.
        if (!reply) return "nobody";
        if (next.kind === "tick") {
          const { items } = reply as Reply<"ListedItems">;
          keep((all) => renumber(all, next.items, items));
        }
        draw(() => {
          settle(next, reply, replayed);
          refresh();
        });
        if (replayed) void look();
        return "answered";
      } catch (e) {
        if (!isFinal(e)) return e instanceof RequestError ? "no" : "cut off";
        try {
          const instead = await refuse(next, e);
          const id = crypto.randomUUID();
          unsent.current.add(id);
          keep((all) =>
            all.flatMap((each): Waiting[] => {
              if (each.id !== next.id) return [each];
              if (!instead) return [];
              return [{ ...instead, id, state: "sending" }];
            }),
          );
          return "answered";
        } catch {
          // What changed could not be read. The same request is refused again later.
          return "cut off";
        }
      }
    },
    [write, without, keep, draw, refresh, settle, refuse, takeOff, look],
  );

  const sending = useRef(false);
  /** Someone asked for this while a request from before was still on its way. */
  const missed = useRef(false);
  const send = useCallback(async () => {
    if (sending.current) {
      missed.current = true;
      return;
    }
    sending.current = true;
    missed.current = false;
    let stuck: Waiting[] = [];
    const isStuck = (each: Waiting) =>
      stuck.some((one) => one.id === each.id || isAfter(each, one));
    try {
      for (;;) {
        const next = latest().find((each) => !isStuck(each));
        if (!next) return;
        const end = await attempt(next);
        if (end === "nobody") return;
        if (end !== "answered") {
          // Without a connection none of them gets through.
          stuck = end === "cut off" ? latest() : [...stuck, next];
          if (missed.current) stuck = [];
          missed.current = false;
          keep((all) =>
            all.map((each) =>
              isStuck(each) ? { ...each, state: "unanswered" } : each,
            ),
          );
        }
        draw(refresh);
      }
    } finally {
      sending.current = false;
    }
  }, [latest, attempt, keep, draw, refresh]);
  resend.current = () => {
    if (latest().length) void send();
  };

  const ask = useCallback(
    (what: Ask, onRefused?: OnRefused) => {
      const id = crypto.randomUUID();
      if (onRefused) refusals.current.set(id, onRefused);
      unsent.current.add(id);
      changes.current++;
      change((all) => [...all, { ...what, id, state: "sending" }]);
      void send();
    },
    [change, send],
  );
  undoOf.current = ask;

  // On arrival, on "Retry connection", and once the page is seen or connected again.
  const arrived = useRef("");
  useEffect(() => {
    const visit = at + " " + looks;
    if (arrived.current === visit && !(online && visible)) return;
    arrived.current = visit;
    resend.current();
    void look();
  }, [at, looks, online, visible, look]);

  // Other pages ask too while something has no answer, because a read that works sends it again.
  const unanswered = waiting.some(({ state }) => state === "unanswered");
  usePoll({
    watch: (following || unanswered) && online && visible ? "list" : null,
    ask: async (signal) => {
      const since = changes.current;
      const next = await readList(signal);
      return next && since === changes.current ? next : null;
    },
    show: (next) => {
      show(next);
      tell("");
      resend.current();
    },
    fail: (e) => tell(errorText(e)),
  });

  const wrote = useCallback(
    (path: string) => {
      if (!CHANGES_LIST.test(path)) return;
      // A read on its way began before this.
      changes.current++;
      void look();
    },
    [look],
  );
  const follow = useCallback((where: RefObject<HTMLElement | null>) => {
    room.current = where;
    setFollowing(true);
    return () => {
      room.current = null;
      setFollowing(false);
    };
  }, []);
  const shopping = useMemo<Shopping>(() => {
    const items = list && shownItems(list.items, waiting);
    return {
      items,
      bought: list?.bought_items ?? [],
      boughtTruncated: !!list?.bought_items_truncated,
      problem,
      waiting,
      left: left.flatMap(({ id, problem }) => {
        const item = items?.find((each) => each.id === id);
        return item ? [{ item, problem }] : [];
      }),
      forgetLeft: (which) =>
        setLeft((all) => all.filter(({ problem }) => problem !== which)),
      look,
      follow,
      add: (items, onRefused) => ask({ kind: "add", items }, onRefused),
      addRecipes: (about, dishes, onRefused) =>
        ask({ kind: "recipes", about, dishes }, onRefused),
      tick: (items, on) => ask({ kind: "tick", on, items }),
      putInStock: (items, bought = {}, onRefused) =>
        ask({ kind: "receive", items, bought }, onRefused),
      remove: (item) => {
        const { id, version } = item;
        const key = crypto.randomUUID();
        const left = [{ id, version, title: titleOf([item]), key }];
        ask({ kind: "takeOff", left, said: [], removed: true });
      },
      leaving: new Set(beingRemoved(waiting)),
      removed,
      giveBack: (purchase, onRefused) =>
        ask({ kind: "return", purchase }, onRefused),
    };
  }, [list, waiting, problem, left, removed, look, follow, ask]);
  return (
    <ShoppingContext.Provider value={shopping}>
      <WroteContext.Provider value={wrote}>{children}</WroteContext.Provider>
    </ShoppingContext.Provider>
  );
}
