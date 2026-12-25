import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Chip, Chips } from "../parts/Chip";
import { Input } from "../parts/Field";
import { More } from "../parts/More";
import { Problem } from "../parts/Section";
import { Empty, Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { plainLetters } from "../recipes/words";
import { NewFoodForm, useNewFood, type OpenFound } from "../stock/NewFood";
import { OpenFood } from "../stock/OpenFood";
import { BuySoon, useBuySoon } from "../stock/BuySoon";
import { FoodGrid, useOrder } from "../stock/StockList";
import { TrackingByKind } from "../stock/TrackingByKind";
import { entryNote, Unsaved } from "../stock/Unsaved";
import { useCorrections } from "../stock/useCorrections";
import { useStock, type Kind } from "../stock/useStock";
import { isListed, type StockedFood } from "../stock/words";
import { foodTitle } from "../Catalog";
import { drawInPlace } from "../steadyPage";
import { usePageTitle } from "./address";
import { useVisit } from "./visit";

const ALL = "";
const OTHER = "other";
const FIRST_OTHERS = 20;

/** The page opens at its top, also after Back or a reload. */
function useTop() {
  useLayoutEffect(() => {
    window.history.scrollRestoration = "manual";
    window.scrollTo(0, 0);
    return () => {
      window.history.scrollRestoration = "auto";
    };
  }, []);
}

const kindOf = (food: StockedFood) => food.category_id ?? OTHER;

/** Every kind that has a food in stock, by name, with how many. */
function useKinds(foods: StockedFood[] | null, kinds: Kind[] | null) {
  return useMemo(() => {
    const count = new Map<string, number>();
    const listed = foods?.filter(isListed) ?? [];
    for (const food of listed)
      count.set(kindOf(food), (count.get(kindOf(food)) ?? 0) + 1);
    const names = [
      ...[...(kinds ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
      { id: OTHER, name: "Other" },
    ];
    return {
      total: listed.length,
      chips: names.flatMap(({ id, name }) =>
        count.has(id) ? [{ id, name, count: count.get(id)! }] : [],
      ),
    };
  }, [foods, kinds]);
}

/** Tells whether the name of a food holds every word that was typed. */
function useFound(foods: StockedFood[] | null, search: string) {
  const letters = useMemo(
    () =>
      new Map(
        foods?.map(({ id, name, form }) => [
          id,
          plainLetters(name + " " + form),
        ]),
      ),
    [foods],
  );
  return useMemo(() => {
    const words = plainLetters(search).split(/\s+/).filter(Boolean);
    return new Set(
      [...letters].flatMap(([id, name]) =>
        words.every((word) => name.includes(word)) ? [id] : [],
      ),
    );
  }, [letters, search]);
}

/** What there is, what looks wrong and what to buy soon. */
export function Stock() {
  usePageTitle("Stock");
  useDeviceTheme();
  useTop();
  const room = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [chip, setChip] = useState(ALL);
  const [all, setAll] = useState(false);
  const [moreOthers, setMoreOthers] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  /** What a name that was typed turned out to be. */
  const [found, setFound] = useState("");
  const stock = useStock(room);
  const { foods, kinds, again } = stock;
  const buying = useBuySoon(room);
  const { check } = buying;
  const corrections = useCorrections(stock, (changed) => void check(changed));
  const { entries, sending } = corrections;
  const { stockPage } = useVisit();

  const search = typed.trim();
  const { total, chips } = useKinds(foods, kinds);
  const kind = chips.some(({ id }) => id === chip) ? chip : ALL;
  const matches = useFound(foods, search);
  const split = !search && kind === ALL;
  const order = useOrder(foods, {
    view: JSON.stringify([kind, search]),
    fits: (food) => !!search || kind === ALL || kindOf(food) === kind,
    search: !!search,
    split,
    all,
    open,
  });

  const byId = useMemo(
    () => new Map(foods?.map((food) => [food.id, food])),
    [foods],
  );
  // All of them stay on the page, so a search only hides and shows.
  const inOrder = [...order.front, ...order.plenty];
  const placed = new Set([...inOrder, ...(search ? order.others : [])]);
  const listed = [
    ...inOrder,
    ...(foods ?? [])
      .filter((food) => isListed(food) && !placed.has(food.id))
      .map(({ id }) => id),
  ].flatMap((id) => byId.get(id) ?? []);
  const shown = new Set(
    [...order.front, ...(split && !all ? [] : order.plenty)].filter(
      (id) => !search || matches.has(id),
    ),
  );
  const others = search
    ? order.others.filter((id) => matches.has(id) || id === open)
    : [];
  const shownOthers = others
    .filter((id, i) => moreOthers || i < FIRST_OTHERS || id === open)
    .flatMap((id) => byId.get(id) ?? []);
  // One that gets its first stock here keeps its place below, so nothing moves under a finger.
  const stockedBelow = shownOthers.filter(isListed);
  const exactly =
    !!search &&
    [...matches].some(
      (id) => plainLetters(byId.get(id)!.name) === plainLetters(search),
    );

  const show = useCallback((id: string) => {
    // What closes above it would push the food away from the finger.
    drawInPlace(() => setOpen((now) => (now === id ? null : id)), room.current);
  }, []);
  const type = (words: string) => {
    setTyped(words);
    setMoreOthers(false);
    setFound("");
  };
  /** Puts the focus on a food, once it is drawn. */
  const focusOn = (id: string, scroll = true) =>
    requestAnimationFrame(() =>
      window.document
        .querySelector<HTMLElement>(`#${CSS.escape("stock-" + id)} button`)
        ?.focus({ preventScroll: !scroll }),
    );
  /** Opens a food from elsewhere on the page, also one that the search or the chip hides. */
  const look = (id: string) => {
    type("");
    setChip(ALL);
    setOpen(id);
    focusOn(id);
  };
  const openFound: OpenFound = async ({ id, name }, says = "") => {
    if (!byId.has(id)) await again();
    type(name);
    setFound(says);
    setOpen(id);
    focusOn(id);
  };
  const adding = useNewFood(openFound);

  // The page that is open by then, which can be a later visit.
  const onTracked = (changed: string[]) => stockPage.current?.look(changed);
  const notes = Object.fromEntries(
    Object.entries(entries).map(([id, entry]) => [
      id,
      entryNote(entry, sending.has(id)),
    ]),
  );
  const openFood = open ? byId.get(open) : undefined;
  const panel = openFood && (
    <OpenFood
      key={openFood.id}
      food={openFood}
      corrections={corrections}
      onLook={() => void again()}
      onTracked={onTracked}
      onFocusLost={() => focusOn(openFood.id, false)}
    />
  );
  const grid = { open, notes, onOpen: show, children: panel };

  return (
    <main data-ui>
      <Band title="Stock">
        <form
          role="search"
          className="w-full md:max-w-dialog md:justify-self-end"
          onSubmit={(e) => e.preventDefault()}
        >
          <Input
            ref={box}
            label="Find or add something"
            hideLabel
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            maxLength={300}
            placeholder="Find or add something"
            value={typed}
            onChange={(e) => type(e.target.value)}
          />
        </form>
      </Band>
      <div ref={room} />
      <div className="mx-auto grid max-w-page gap-6 px-4 py-5 md:px-6">
        <Unsaved
          corrections={corrections}
          open={openFood?.id ?? null}
          isGone={(id) => !!foods && !byId.has(id)}
          onOpen={look}
        />
        {kinds && <NewFoodForm adding={adding} kinds={kinds} />}
        <BuySoon buying={buying} hidden={!!search} />
        <section aria-labelledby="everything" className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <h2 id="everything" className="text-xl font-bold">
              {search ? "Found in your stock" : "Everything"}
            </h2>
            {!search && total > 0 && (
              <Chips label="Kinds of food" className="max-md:w-full">
                <Chip chosen={kind === ALL} onClick={() => setChip(ALL)}>
                  All {total}
                </Chip>
                {chips.map(({ id, name, count }) => (
                  <Chip
                    key={id}
                    chosen={kind === id}
                    onClick={() => setChip(id)}
                  >
                    {name} {count}
                  </Chip>
                ))}
              </Chips>
            )}
          </div>
          {!search && total > 0 && (
            <p className="text-quiet">
              Goes down by itself when you cook. Tap something only if it looks
              wrong.
            </p>
          )}
          {found && <p role="status">{found}</p>}
          {!foods && !stock.problem && !stock.offline && (
            <Loading words="Loading your stock…" />
          )}
          {!foods && stock.offline && (
            <Empty title="You are offline">
              <p>Your stock shows here once the connection is back.</p>
            </Empty>
          )}
          {stock.problem && (foods || !stock.offline) && (
            <Failed
              title="Your stock could not load."
              onRetry={() => void stock.retry()}
            >
              <p>{stock.problem}</p>
              {foods && <p>What you see is from before.</p>}
            </Failed>
          )}
          {foods && !search && !listed.length && !shown.size && (
            <Empty title="No stock yet">
              <p>
                It fills up when you put bought things in stock on Shopping, and
                goes down when you cook. You can also find a food above and say
                how much there is.
              </p>
            </Empty>
          )}
          {search && foods && !shown.size && (
            <p role="status">
              {stockedBelow.length
                ? `Now in stock, below: ${stockedBelow.map(foodTitle).join(", ")}.`
                : "Nothing in your stock has a name like that."}
            </p>
          )}
          {!!listed.length && (
            <FoodGrid label="Stock" foods={listed} shown={shown} {...grid} />
          )}
          {split && !all && !!order.plenty.length && (
            <Button
              className="justify-self-center"
              onClick={() => {
                setAll(true);
                focusOn(order.plenty[0], false);
              }}
            >
              Show {order.plenty.length} more with plenty left
            </Button>
          )}
        </section>
        {!!shownOthers.length && (
          <section aria-labelledby="others" className="grid gap-3">
            <h2 id="others" className="text-xl font-bold">
              Other foods
            </h2>
            <FoodGrid label="Other foods" foods={shownOthers} {...grid} />
            {others.length > shownOthers.length && (
              <Button
                className="justify-self-center"
                onClick={() => {
                  setMoreOthers(true);
                  focusOn(
                    others.find(
                      (id) => !shownOthers.some((food) => food.id === id),
                    )!,
                    false,
                  );
                }}
              >
                Show {others.length - shownOthers.length} more
              </Button>
            )}
          </section>
        )}
        {search && foods && !exactly && !adding.form && (
          <div className="grid justify-items-start gap-2">
            <Button
              look="main"
              busy={adding.busy && "Looking…"}
              onClick={() => void adding.start(search)}
            >
              Add “{search}”
            </Button>
            {adding.problem && <Problem>{adding.problem}</Problem>}
          </div>
        )}
        <div className="grid gap-2">
          {kinds && (
            <More title="Tracking by kind of food">
              <TrackingByKind kinds={kinds} onTracked={onTracked} />
            </More>
          )}
          <Link
            to="/foods"
            className="inline-flex min-h-11 items-center justify-self-start font-semibold underline underline-offset-4"
          >
            All foods the app knows
          </Link>
        </div>
      </div>
    </main>
  );
}
