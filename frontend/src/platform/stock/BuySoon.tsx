import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useOnline, useVisible } from "../pages/useOnline";
import { Level } from "../parts/Bar";
import { Button } from "../parts/Button";
import { Tick } from "../parts/Checkbox";
import { Failed, Loading } from "../parts/States";
import { listed } from "../shopping/lines";
import { useShoppingList } from "../shopping/ShoppingList";
import { useOffers } from "../shopping/useOffers";
import { useMedia } from "../useMedia";
import { soonBar, soonWords, type Soon } from "./buySoonWords";
import { LOW } from "./words";

/** The server takes no more in one request. */
const AT_ONCE = 100;

const NONE: ReadonlySet<string> = new Set();

/** How it stands with a food whose stock changed after its row was read. */
type Doubt = "checking" | "failed";
/** `old` when its stock changed and the newest reply no longer has it, so its reason is over. */
type Shown = Soon & { old?: boolean };

/**
 * What to buy soon. `check` is for foods whose stock or tracking was just changed: what their rows
 * say can be wrong, so they say nothing until the offers were read once more.
 */
export function useBuySoon(room: RefObject<HTMLElement | null>) {
  const shopping = useShoppingList();
  // What Undo takes off is gone here before the server knows, so an answer would be too old.
  const wait = shopping.waiting.some(({ kind }) => kind === "takeOff");
  const offers = useOffers({ wait, room });
  const online = useOnline();
  const visible = useVisible();
  const here = online && visible && !wait;
  const [doubts, setDoubts] = useState<Record<string, Doubt>>({});
  const now = useRef({ error: offers.error, here, wait });
  now.current = { error: offers.error, here, wait };
  const turn = useRef(0);
  const { again, data } = offers;

  const check = useCallback(
    async (foods: string[]) => {
      const mine = ++turn.current;
      setDoubts((all) => {
        const about = [...Object.keys(all), ...foods];
        return Object.fromEntries(about.map((id) => [id, "checking"]));
      });
      await again();
      // A later one asks for these foods too.
      if (mine !== turn.current) return;
      const { error, here, wait } = now.current;
      // Nothing was asked yet. It is once the Undo has its answer.
      if (wait && !error) return;
      setDoubts((all) =>
        error || !here
          ? Object.fromEntries(Object.keys(all).map((id) => [id, "failed"]))
          : {},
      );
    },
    [again],
  );
  // The offers are read again by themselves then, but not for what is in doubt.
  const doubtful = Object.keys(doubts).length > 0;
  const wasHere = useRef(here);
  useEffect(() => {
    const returned = here && !wasHere.current;
    wasHere.current = here;
    if (returned && doubtful) void check([]);
  }, [here, doubtful, check]);

  const onList = new Set(shopping.items?.map(({ food }) => food?.id));
  const adding = new Map(
    shopping.waiting.flatMap((each) =>
      each.kind === "add"
        ? each.items.map(({ food_id }) => [food_id ?? "", each.state] as const)
        : [],
    ),
  );
  // What is being taken off is not among the items any more, so this remembers its food.
  const foodOf = useRef(new Map<string, string>());
  for (const { id, food } of shopping.items ?? [])
    if (food) foodOf.current.set(id, food.id);
  const takingOff = new Map(
    shopping.waiting.flatMap((each) =>
      each.kind === "takeOff"
        ? each.left.map(({ id }) => [foodOf.current.get(id), each.state])
        : [],
    ),
  );
  // An Add that was sent again is over before the list that has it was read. Until then its food
  // is on neither, and a second press would add it twice.
  const [unread, setUnread] = useState<ReadonlySet<string>>(NONE);
  const wasAdding = useRef<string[]>([]);
  const [reads, setReads] = useState(0);
  const { look, problem, waiting, items } = shopping;
  useLayoutEffect(() => {
    const over = wasAdding.current.filter((id) => !adding.has(id));
    wasAdding.current = [...adding.keys()];
    const missing = over.filter((id) => items && !onList.has(id));
    if (!missing.length) return;
    setUnread((all) => new Set([...all, ...missing]));
    void look().then(() => setReads((now) => now + 1));
    // The two are worked out from these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, items, look]);
  useEffect(() => {
    if (!problem) setUnread(NONE);
  }, [reads, problem]);
  /** Pressed here while nobody could read the list. */
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const stateOf = (id: string) =>
    adding.has(id)
      ? adding.get(id) === "sending"
        ? "adding"
        : "unsure"
      : takingOff.has(id)
        ? takingOff.get(id) === "sending"
          ? "taking off"
          : "unsure off"
        : unread.has(id) && !onList.has(id)
          ? problem
            ? "unsure"
            : "adding"
          : (shopping.items ? onList.has(id) : pressed.has(id))
            ? "listed"
            : "free";

  // A row keeps its place. One that is no longer offered goes with the next reply, unless it was
  // put on the list here, because then that is why.
  const drawn = useRef<{ data: typeof data; rows: Shown[] }>({
    data: null,
    rows: [],
  });
  if (data && drawn.current.data !== data) {
    const offered = new Map(data.buy_soon.map((row) => [row.food.id, row]));
    const before = drawn.current.rows.flatMap((row): Shown[] => {
      const { id } = row.food;
      const found = offered.get(id);
      offered.delete(id);
      if (found) return [found];
      return stateOf(id) === "free"
        ? []
        : [{ ...row, old: row.old || id in doubts }];
    });
    drawn.current = { data, rows: [...before, ...offered.values()] };
  }
  const { rows } = drawn.current;

  const add = (foods: Array<Soon["food"]>) => {
    setPressed((all) => new Set([...all, ...foods.map(({ id }) => id)]));
    for (let i = 0; i < foods.length; i += AT_ONCE) {
      const some = foods.slice(i, i + AT_ONCE);
      shopping.add(
        some.map(({ id, name }) => ({
          name,
          food_id: id,
          added_from: "buy_soon",
        })),
        () => {
          setPressed(
            (all) =>
              new Set([...all].filter((id) => !some.some((f) => f.id === id))),
          );
          // The list says why.
          return false;
        },
      );
    }
  };
  return {
    offers,
    rows,
    doubts,
    check,
    stateOf,
    add,
    /** Sends once more what has no answer. */
    repeat: () => void shopping.look(),
  };
}
type Buying = ReturnType<typeof useBuySoon>;

/** Foods to buy soon, each with its reason and a button that puts it on the shopping list. */
export function BuySoon({
  buying,
  hidden,
}: {
  buying: Buying;
  hidden: boolean;
}) {
  const { offers, rows, doubts, stateOf, add, repeat } = buying;
  const dark = useMedia("(prefers-color-scheme: dark)");
  if (offers.state !== "ready")
    return (
      <div hidden={hidden}>
        {offers.state === "loading" ? (
          <Loading words="Looking at what to buy soon…" />
        ) : (
          <Failed
            title="What to buy soon could not load."
            onRetry={() => void offers.again()}
          >
            <p>{offers.error}</p>
          </Failed>
        )}
      </div>
    );
  if (!rows.length && !offers.error) return null;
  const free = rows.filter(({ food }) => stateOf(food.id) === "free");
  const unsure = rows.some(({ food }) => stateOf(food.id) === "unsure");
  const listing = rows.some(({ food }) => stateOf(food.id) !== "listed");
  const moving = rows.some(({ food }) =>
    ["adding", "taking off"].includes(stateOf(food.id)),
  );
  const off = rows.filter(({ food }) => stateOf(food.id) === "unsure off");
  const lined = rows.some(
    (row) =>
      !row.old && !doubts[row.food.id] && soonBar(row)?.need !== undefined,
  );
  return (
    <section
      hidden={hidden}
      aria-labelledby="buy-soon"
      className="gap-3 rounded-xl bg-soft p-4 not-[[hidden]]:grid md:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div>
          <h2 id="buy-soon" className="text-xl font-bold">
            Buy soon
          </h2>
          {lined && (
            <p className="text-sm text-quiet">
              The {dark ? "light" : "dark"} line is what this week’s dinners
              need
            </p>
          )}
        </div>
        {rows.length > 0 && (
          <Button
            disabled={!free.length && !unsure}
            busy={!free.length && !unsure && moving && "Saving…"}
            onClick={() => {
              if (free.length) add(free.map(({ food }) => food));
              else repeat();
            }}
          >
            {listing ? "Add all to Shopping" : "All on the list"}
          </Button>
        )}
      </div>
      {offers.error && (
        <p className="flex flex-wrap items-center gap-x-3">
          What to buy soon could not be read again.
          <Button look="inline" onClick={() => void buying.check([])}>
            Try again
          </Button>
        </p>
      )}
      {off.length > 0 && (
        <p role="status" className="flex flex-wrap items-center gap-x-3">
          It is not certain that {listed(off.map(({ food }) => food.name))}{" "}
          {off.length > 1 ? "were" : "was"} taken off the list.
          <Button look="inline" onClick={repeat}>
            Try again
          </Button>
        </p>
      )}
      <ul aria-label="Buy soon">
        {rows.map((row) => (
          <Row key={row.food.id} row={row} buying={buying} />
        ))}
      </ul>
    </section>
  );
}

function Row({ row, buying }: { row: Shown; buying: Buying }) {
  const { food } = row;
  const doubt = buying.doubts[food.id];
  const state = buying.stateOf(food.id);
  const words = row.old ? "" : soonWords(row);
  const bar = doubt || row.old ? null : soonBar(row);
  return (
    <li className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 border-t border-line py-3 md:grid-cols-[1fr_16rem_auto]">
      <div className="min-w-0">
        <p className="font-bold wrap-anywhere">{food.name}</p>
        <p className="text-sm text-quiet">
          {!doubt ? (
            words
          ) : doubt === "checking" ? (
            "Checking again…"
          ) : (
            <>
              Its stock changed, and this could not be checked again.{" "}
              <Button look="inline" onClick={() => void buying.check([])}>
                Try again<span className="sr-only">: {food.name}</span>
              </Button>
            </>
          )}
        </p>
        {state === "unsure" && (
          <p role="status" className="text-sm font-semibold">
            It is not certain that it is on the list.
          </p>
        )}
      </div>
      <div className="min-w-24 justify-self-end text-center md:order-last">
        {state === "listed" ? (
          <span className="inline-flex min-h-11 items-center gap-2 font-semibold">
            <Tick className="size-4" />
            On the list
          </span>
        ) : (
          <Button
            look="main"
            className="w-full"
            busy={
              state === "adding"
                ? "Adding…"
                : state === "taking off" && "Taking off…"
            }
            disabled={state === "unsure off"}
            onClick={() =>
              state === "unsure" ? buying.repeat() : buying.add([food])
            }
          >
            Add<span className="sr-only"> {food.name}</span>
          </Button>
        )}
      </div>
      {bar && (
        <div className="col-span-full md:col-span-1">
          <Level
            label={food.name}
            words={words}
            low={bar.part <= LOW}
            {...bar}
          />
        </div>
      )}
    </li>
  );
}
