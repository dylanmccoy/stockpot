import {
  memo,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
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
import {
  CHECKING,
  historyText,
  minutesText,
  NOT_CHECKED,
  plainLetters,
  type CardRecipe,
} from "./recipes/words";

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
  search: string;
  /** The foods that every recipe has to use. */
  uses: Uses;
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
  search,
  uses,
  show,
  onShow,
  first,
  actions,
  room,
  children,
}: Props) {
  const pickFood = useRef<HTMLButtonElement>(null);
  const matches = useSearch(search);
  const { picked, recipes: using, problem: usesProblem } = uses;
  /** Whether it is known which recipes use the picked foods. */
  const answered = !picked.length || !!using;
  const used = useMemo(
    () =>
      !recipes || !answered
        ? []
        : using && picked.length
          ? recipes.filter(({ id }) => using.has(id))
          : recipes,
    [recipes, answered, using, picked.length],
  );
  const found = useMemo(
    () => used.filter((recipe) => matches(recipe.title)),
    [used, matches],
  );
  const fits = (CHIPS.find(([id]) => id === show) ?? CHIPS[0])[2];
  const shown = useMemo(() => found.filter(fits), [found, fits]);
  const unknown = !!recipes?.some(({ status }) => !status);
  /** The number of a chip. Of one that nobody knows it is empty and not 0. */
  const count = (id: string, fits: (recipe: CardRecipe) => boolean) =>
    recipes && answered && !(unknown && id === NOW)
      ? found.filter(fits).length
      : "";
  const names = namesOf(picked);
  const notRead = `Recipes with ${names} could not load.`;
  /** Whether nobody knows yet which of the found recipes the chip leaves. */
  const waiting = unknown && show === NOW && !!used.length;
  function says() {
    if (usesProblem) return notRead;
    if (picked.length && (!answered || !recipes))
      return `Looking for recipes with ${names}…`;
    if (picked.length && !used.length)
      return using?.size
        ? `No recipe in this list uses ${names}, but an archived or new one does.`
        : `No recipe uses ${names}${picked.length > 1 ? " together" : ""}.`;
    if (waiting)
      return checking
        ? "Your stock is still being checked. What you can make now shows up here."
        : "Your stock could not be checked, so nobody knows what you can make now.";
    if (shown.length) return null;
    return picked.length
      ? `No recipe with ${names} matches. Try another word or filter.`
      : "No recipe matches. Try another word or filter.";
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
          {actions}
        </div>
        <PickedFoods uses={uses} button={pickFood} />
        <div ref={room} />
      </div>
      <p role="status" className="sr-only">
        {failed
          ? "Your stock could not be checked."
          : unknown && checking && "Checking your stock…"}
      </p>
      {children}
      {(recipes?.length || (!!picked.length && (recipes || checking))) && (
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
          {recipes &&
            !!picked.length &&
            answered &&
            !shown.length &&
            !waiting && (
              <KeepsFocus to={pickFood}>
                <Button className="justify-self-start" onClick={uses.clear}>
                  {picked.length > 1 ? "Clear these foods" : "Clear this food"}
                </Button>
              </KeepsFocus>
            )}
        </>
      )}
      {!!recipes?.length && (
        <>
          <RecipeCards
            recipes={recipes}
            shown={shown}
            unknown={checking ? CHECKING : NOT_CHECKED}
            first={first}
          />
        </>
      )}
    </>
  );
}

/** The recipes that are `shown`. The page has the cards near the reader, and room for the others. */
const RecipeCards = memo(Cards);
function Cards({
  recipes,
  shown,
  unknown,
  first,
}: {
  recipes: CardRecipe[];
  shown: CardRecipe[];
  /** What a card says while nobody knows what the recipe lacks. */
  unknown: string;
  first?: string;
}) {
  const grid = useRef<HTMLUListElement>(null);
  const lines = useFoodLines(recipes, unknown, grid);
  const parts = useNearCards(shown, grid, first);
  return (
    // Fewer columns where more would leave no room for the words, as with large text. On a phone
    // the margins and paddings do not grow with the text, because it needs that room.
    <ul
      ref={grid}
      aria-label="Recipes"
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
                <RecipeCard recipe={recipe} food={lines.get(recipe.id) ?? ""} />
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
function OneCard({ recipe, food }: { recipe: CardRecipe; food: string }) {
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
      </div>
    </Card>
  );
}
