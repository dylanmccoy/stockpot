import {
  memo,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { dishTone } from "./dish/colors";
import { DishDrawing } from "./dish/DishDrawing";
import { useLinkTo } from "./pages/address";
import { Card, CardLink } from "./parts/Card";
import { Chip, Chips } from "./parts/Chip";
import { Button } from "./parts/Button";
import { Failed } from "./parts/States";
import { KeepsFocus, PickedFoods, PickFood } from "./recipes/PickedFoods";
import { namesOf, type Uses } from "./recipes/useUses";
import { FOOD_LINE, useFoodLines, WORDS } from "./recipes/useFoodLines";
import { useNearCards } from "./recipes/useNearCards";
import { LONGEST_SEARCH, type FoundLine, type Typed } from "./recipes/useWords";
import {
  CHECKING,
  historyText,
  minutesText,
  NOT_CHECKED,
  plainLetters,
  type CardRecipe,
} from "./recipes/words";
import { PickedTags, PickTag } from "./tags/PickedTags";
import { inWords } from "./tags/tags";
import {
  hasAll,
  type PickedTags as Picked,
  type TagChange,
} from "./tags/usePickedTags";

const QUICK_MINUTES = 30;
/** The chip that needs to know what each recipe lacks. */
const NOW = "now";
const CHIPS: Array<
  [id: string, name: string, fits: (recipe: CardRecipe) => boolean]
> = [
  ["", "All", () => true],
  [NOW, "Can make now", ({ status }) => status === "ready"],
  [
    "quick",
    `${QUICK_MINUTES} min or less`,
    ({ total_minutes }) =>
      total_minutes !== null && total_minutes <= QUICK_MINUTES,
  ],
];

/** Tells whether a title holds every word that was typed. */
export function useSearch(search: string) {
  // With 2,500 titles, reading each again would take a slow phone half of its time for a letter.
  const [read] = useState(() => new Map<string, string>());
  return useMemo(() => {
    const words = plainLetters(search).split(/\s+/).filter(Boolean);
    return (title: string) => {
      const letters = read.get(title) ?? plainLetters(title);
      read.set(title, letters);
      return words.every((word) => letters.includes(word));
    };
  }, [search, read]);
}

type Props = {
  /** In the order of their titles. Null while they are on their way. */
  recipes: CardRecipe[] | null;
  /** Whether the answer for the recipes without one is on its way. Otherwise it could not be read. */
  checking: boolean;
  /** Whether what the recipes lack could not be read, which the page then tells. */
  failed: boolean;
  /** What is in the search box, and what the server found for it. */
  typed: Typed;
  /** The foods that every recipe has to use. */
  uses: Uses;
  /** The tags that every recipe has to have. */
  tags: Picked & {
    onChanged: (change: TagChange) => void;
    /** Whether an archived recipe has them and uses the foods. Null while nobody knows. */
    archived: boolean | null;
  };
  /** The chosen chip. */
  show: string;
  onShow: (show: string) => void;
  /** The id of the recipe that Back goes to. */
  first?: string;
  /** Beside the chips. */
  actions: ReactNode;
  /** Stands above everything that can change by itself. See `drawInPlace`. */
  room: Ref<HTMLDivElement>;
  /** Between the chips and the recipes, such as what is being imported. */
  children?: ReactNode;
};

/** The recipes that can be cooked, with their numbers by kind. */
export function RecipeLibrary({
  recipes,
  checking,
  failed,
  typed,
  uses,
  tags,
  show,
  onShow,
  first,
  actions,
  room,
  children,
}: Props) {
  const pickFood = useRef<HTMLButtonElement>(null);
  const pickTag = useRef<HTMLButtonElement>(null);
  const tagged = tags.picked;
  const { words, lines } = typed;
  const matches = useSearch(words);
  const { picked, recipes: using, problem: usesProblem } = uses;
  /** Whether it is known which recipes use the picked foods. */
  const answered = !picked.length || !!using;
  const used = useMemo(() => {
    if (!recipes || !answered) return [];
    const kept =
      using && picked.length
        ? recipes.filter(({ id }) => using.has(id))
        : recipes;
    return tagged.length ? kept.filter((each) => hasAll(each, tagged)) : kept;
  }, [recipes, answered, using, picked.length, tagged]);
  const titled = useMemo(
    () => used.filter((recipe) => matches(recipe.title)),
    [used, matches],
  );
  /** What only the server found. */
  const others = useMemo(
    () =>
      lines
        ? used.filter(({ id, title }) => lines.has(id) && !matches(title))
        : [],
    [used, matches, lines],
  );
  const fits = (CHIPS.find(([id]) => id === show) ?? CHIPS[0])[2];
  const shown = useMemo(() => titled.filter(fits), [titled, fits]);
  const shownOthers = useMemo(() => others.filter(fits), [others, fits]);
  /** Whether nobody knows what else has the words, or has now. */
  const unsearched = !!words && (!lines || !!typed.problem);
  const nothing = !shown.length && !shownOthers.length && !unsearched;
  const unknown = !!recipes?.some(({ status }) => !status);
  /** The number of a chip. Of one that nobody knows it is empty and not 0. */
  const count = (id: string, fits: (recipe: CardRecipe) => boolean) => {
    if (!recipes || !answered || (unknown && id === NOW)) return "";
    const number = titled.filter(fits).length + others.filter(fits).length;
    return number || !unsearched ? number : "";
  };
  const names = namesOf(picked);
  const notRead = `Recipes with ${names} could not load.`;
  /** Whether nobody knows yet which of the found recipes the chip leaves. */
  const waiting = unknown && show === NOW && !!used.length;
  function says() {
    if (usesProblem) return notRead;
    if (picked.length && (!answered || !recipes))
      return `Looking for recipes with ${names}…`;
    if (tagged.length && !used.length) {
      const who =
        tags.archived === false ? "No recipe" : "No recipe in this list";
      const what = picked.length
        ? ` with ${inWords(tagged)} uses ${names}`
        : ` has ${inWords(tagged)}`;
      const both = (picked.length || tagged.length) > 1 ? " together" : "";
      return `${who}${what}${both}${tags.archived ? ", but an archived one does" : ""}.`;
    }
    if (picked.length && !used.length)
      return using?.size
        ? `No recipe in this list uses ${names}, but an archived or new one does.`
        : `No recipe uses ${names}${picked.length > 1 ? " together" : ""}.`;
    if (waiting)
      return checking
        ? "Your stock is still being checked. What you can make now shows up here."
        : "Your stock could not be checked, so nobody knows what you can make now.";
    if (!nothing) return null;
    const having = [tagged.length && inWords(tagged), picked.length && names]
      .filter(Boolean)
      .join(" and with ");
    return `No recipe ${having && `with ${having} `}matches. Try another word or filter.`;
  }
  return (
    <>
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <Chips label="Show" className="max-md:w-full md:grow">
            {CHIPS.map(([id, name, fits]) => (
              <Chip key={id} chosen={show === id} onClick={() => onShow(id)}>
                <span className="whitespace-nowrap">
                  {name}{" "}
                  <span
                    // Its number comes later than the others, and may move nothing then.
                    className="inline-block tabular-nums"
                    style={
                      id === NOW
                        ? { minWidth: `${recipes?.length ?? 0}`.length + "ch" }
                        : undefined
                    }
                  >
                    {count(id, fits)}
                  </span>
                </span>
              </Chip>
            ))}
          </Chips>
          <PickFood uses={uses} button={pickFood} />
          <PickTag tags={tags} button={pickTag} onChanged={tags.onChanged} />
          {actions}
        </div>
        <PickedFoods uses={uses} button={pickFood} />
        <PickedTags tags={tags} button={pickTag} />
        <div ref={room} />
      </div>
      <p role="status" className="sr-only">
        {failed
          ? "Your stock could not be checked."
          : unknown && checking && "Checking your stock…"}
      </p>
      {children}
      {(recipes?.length ||
        (!!tagged.length && recipes) ||
        (!!picked.length && (recipes || checking))) && (
        <>
          <p role="status" className={usesProblem ? "sr-only" : "empty:hidden"}>
            {says()}
          </p>
          {usesProblem && (
            <KeepsFocus to={pickFood}>
              <Failed title={notRead} quiet onRetry={uses.retry}>
                <p>{usesProblem}</p>
              </Failed>
            </KeepsFocus>
          )}
          {recipes && answered && (nothing || !used.length) && !waiting && (
            <div className="flex flex-wrap gap-2 empty:hidden">
              {!!picked.length && (
                <KeepsFocus to={pickFood}>
                  <Button onClick={uses.clear}>
                    {picked.length > 1
                      ? "Clear these foods"
                      : "Clear this food"}
                  </Button>
                </KeepsFocus>
              )}
              {!!tagged.length && (
                <KeepsFocus to={pickTag}>
                  <Button onClick={tags.clear}>
                    {tagged.length > 1 ? "Clear these tags" : "Clear this tag"}
                  </Button>
                </KeepsFocus>
              )}
            </div>
          )}
        </>
      )}
      {!!recipes?.length && (
        <>
          <Lists
            recipes={recipes}
            shown={shown}
            others={
              // While the chip waits for the stock, nobody knows that there are none.
              words &&
              used.length &&
              !nothing &&
              (!waiting || unsearched || shownOthers.length)
                ? shownOthers
                : null
            }
            hidden={others.length > shownOthers.length}
            waiting={waiting}
            typed={typed}
            unknown={checking ? CHECKING : NOT_CHECKED}
            first={first}
            focusTo={pickFood}
          />
        </>
      )}
    </>
  );
}

const LOOKING = "Looking in ingredients and steps…";
const NOT_SEARCHED = "Ingredients and steps were not searched.";

/**
 * The recipes that were found by their title. Below them come the `others` that the server found, or
 * why there are none yet, so that moves no card.
 */
const Lists = memo(BothLists);
function BothLists({
  recipes,
  shown,
  others,
  hidden,
  waiting,
  typed,
  unknown,
  first,
  focusTo,
}: {
  recipes: CardRecipe[];
  shown: CardRecipe[];
  /** Null when nobody typed, or when nothing matches at all, which the page tells elsewhere. */
  others: CardRecipe[] | null;
  /** Whether the chip leaves some of them out. */
  hidden: boolean;
  /** Whether nobody knows yet which ones it leaves out. */
  waiting: boolean;
  typed: Typed;
  /** What a card says while nobody knows what the recipe lacks. */
  unknown: string;
  first?: string;
  /** Gets the focus when the heading had it and goes. */
  focusTo: RefObject<HTMLElement | null>;
}) {
  const { words, lines, asked, problem, tooLong, retry } = typed;
  const grid = useRef<HTMLUListElement>(null);
  const foods = useFoodLines(recipes, unknown, grid);
  const heading = useRef<HTMLHeadingElement>(null);
  const named = useId();
  const looking = !lines && !problem && !tooLong;
  const more = others?.length ?? 0;
  const failed = lines
    ? "Ingredients and steps were not searched again."
    : NOT_SEARCHED;
  return (
    <>
      <RecipeCards
        label={{ "aria-label": "Recipes" }}
        grid={grid}
        shown={shown}
        foods={foods}
        first={first}
      />
      {others && (
        <KeepsFocus to={focusTo}>
          <h2
            ref={heading}
            id={named}
            tabIndex={-1}
            className="text-xl leading-snug font-bold"
          >
            More recipes with these words
          </h2>
        </KeepsFocus>
      )}
      {!!more && (
        <RecipeCards
          // Lines of other words make cards of another height.
          key={words}
          label={{ "aria-labelledby": named }}
          shown={others!}
          foods={foods}
          lines={lines}
          first={first}
        />
      )}
      {others && (
        <>
          {looking && (
            // The next one says it, once for each search and not for each letter.
            <p aria-hidden className="text-quiet">
              {LOOKING}
            </p>
          )}
          <p
            role="status"
            className={looking || problem || more ? "sr-only" : undefined}
          >
            {looking
              ? asked && LOOKING
              : problem
                ? failed
                : tooLong
                  ? `${NOT_SEARCHED} They can be searched for up to ${LONGEST_SEARCH} letters, and this is longer.`
                  : waiting
                    ? null
                    : more
                      ? `${more} more with these words.`
                      : hidden
                        ? "The others with these words do not fit this filter."
                        : "No other recipe matches."}
          </p>
        </>
      )}
      {others && problem && (
        <KeepsFocus to={heading}>
          <Failed title={failed} quiet onRetry={() => void retry()}>
            <p>{problem}</p>
          </Failed>
        </KeepsFocus>
      )}
    </>
  );
}

/** The recipes that are `shown`. The page has the cards near the reader, and room for the others. */
function RecipeCards({
  label,
  grid: given,
  shown,
  foods,
  lines,
  first,
}: {
  label: { "aria-label": string } | { "aria-labelledby": string };
  grid?: RefObject<HTMLUListElement | null>;
  shown: CardRecipe[];
  /** What each card says of the food. */
  foods: Map<string, string>;
  lines?: Typed["lines"];
  first?: string;
}) {
  const own = useRef<HTMLUListElement>(null);
  const grid = given ?? own;
  const parts = useNearCards(shown, grid, first);
  return (
    // Fewer columns where more would leave no room for the words, as with large text. On a phone
    // the margins and paddings do not grow with the text, because it needs that room.
    <ul
      ref={grid}
      {...label}
      className="relative [overflow-anchor:none] mx-[calc(min(1rem,5vw)-1rem)] grid grid-cols-[repeat(auto-fill,minmax(min(100%,10.75rem),1fr))] gap-3 md:mx-0 md:grid-cols-[repeat(auto-fill,minmax(min(100%,max(13rem,22%)),1fr))] md:gap-5"
    >
      {parts.flatMap(({ key, block, start, cards, height }) =>
        cards.length
          ? cards.map((recipe, i) => (
              <li
                key={recipe.id}
                id={"recipe-" + recipe.id}
                data-block={block}
                data-turns
                aria-setsize={shown.length}
                aria-posinset={start + i + 1}
                className="grid"
              >
                <RecipeCard
                  recipe={recipe}
                  food={foods.get(recipe.id) ?? ""}
                  lines={lines?.get(recipe.id)}
                />
              </li>
            ))
          : [
              <li
                key={key}
                data-block={block}
                aria-hidden
                className="col-span-full"
                style={{ height }}
              />,
            ],
      )}
    </ul>
  );
}

const RecipeCard = memo(OneCard);
function OneCard({
  recipe,
  food,
  lines,
}: {
  recipe: CardRecipe;
  food: string;
  /** Where the typed words are, if the title lacks some. */
  lines?: FoundLine[];
}) {
  const { id, title, drawing, status, total_minutes } = recipe;
  const link = useLinkTo("/recipes/" + id);
  const minutes = minutesText(total_minutes);
  const history = historyText(recipe);
  return (
    <Card opens tone={dishTone(drawing)}>
      <div className="h-28 overflow-hidden md:h-40">
        <DishDrawing
          words={drawing}
          className="turns ml-[16%] w-full max-w-none"
        />
      </div>
      <div className={WORDS}>
        <h2 className="text-lg leading-snug wrap-anywhere">
          <CardLink {...link}>{title}</CardLink>
        </h2>
        <p className="text-sm empty:hidden">
          {minutes}
          {history && (
            <span className="max-lg:hidden">
              {minutes && " · "}
              {history}
            </span>
          )}
        </p>
        <p
          data-food
          className={[
            FOOD_LINE,
            status === "ready" && "text-good",
            // These words cannot be fewer, so on a phone they come close to the edge.
            status === "unsure" && "max-md:-mr-2",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <span
            // Smaller letters in a line as high as the others, because this answer comes after the card.
            className={
              status === "unsure"
                ? "max-md:text-xs max-md:tracking-title"
                : undefined
            }
          >
            {food}
          </span>
        </p>
        {!!lines?.length && (
          <ul className="mt-1 grid gap-1 text-sm">
            {lines.map((texts, i) => (
              <li key={i} className="wrap-anywhere">
                {texts.map((text, i) =>
                  i % 2 ? (
                    <mark
                      key={i}
                      className="rounded-sm bg-tint-yellow font-bold text-ink underline"
                    >
                      {text}
                    </mark>
                  ) : (
                    text
                  ),
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
