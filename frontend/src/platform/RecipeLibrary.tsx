import { memo, useMemo, useRef, type ReactNode, type Ref } from "react";
import { dishTone } from "./dish/colors";
import { DishDrawing } from "./dish/DishDrawing";
import { useLinkTo } from "./pages/address";
import { Card, CardLink } from "./parts/Card";
import { Chip, Chips } from "./parts/Chip";
import { FOOD_LINE, useFoodLines } from "./recipes/useFoodLines";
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
  return useMemo(() => {
    const words = plainLetters(search).split(/\s+/).filter(Boolean);
    return (title: string) => {
      const letters = plainLetters(title);
      return words.every((word) => letters.includes(word));
    };
  }, [search]);
}

type Props = {
  /** In the order of their titles. Null while they are on their way. */
  recipes: CardRecipe[] | null;
  /** Whether the answer for the recipes without one is on its way. Otherwise it could not be read. */
  checking: boolean;
  search: string;
  /** The chosen chip. */
  show: string;
  onShow: (show: string) => void;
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
  search,
  show,
  onShow,
  actions,
  room,
  children,
}: Props) {
  const matches = useSearch(search);
  const found = useMemo(
    () => recipes?.filter((recipe) => matches(recipe.title)) ?? [],
    [recipes, matches],
  );
  const fits = (CHIPS.find(([id]) => id === show) ?? CHIPS[0])[2];
  const shown = useMemo(() => new Set(found.filter(fits)), [found, fits]);
  const unknown = !!recipes?.some(({ status }) => !status);
  /** The number of a chip. Of one that nobody knows it is empty and not 0. */
  const count = (id: string, fits: (recipe: CardRecipe) => boolean) =>
    recipes && !(unknown && id === NOW) ? found.filter(fits).length : "";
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
          {actions}
        </div>
        <div ref={room} />
      </div>
      <p role="status" className="sr-only">
        {unknown &&
          (checking
            ? "Checking your stock…"
            : "Your stock could not be checked.")}
      </p>
      {children}
      {!!recipes?.length && (
        <>
          <p role="status" className="empty:hidden">
            {unknown && show === NOW
              ? checking
                ? "Your stock is still being checked. What you can make now shows up here."
                : "Your stock could not be checked, so nobody knows what you can make now."
              : !shown.size && "No recipe matches. Try another word or filter."}
          </p>
          <RecipeCards
            recipes={recipes}
            shown={shown}
            unknown={checking ? CHECKING : NOT_CHECKED}
          />
        </>
      )}
    </>
  );
}

/**
 * Every recipe stays on the page, and those that are not `shown` are hidden. Making 300 drawings
 * again when a search is cleared would take a slow phone a quarter of a second.
 */
const RecipeCards = memo(Cards);
function Cards({
  recipes,
  shown,
  unknown,
}: {
  recipes: CardRecipe[];
  shown: Set<CardRecipe>;
  /** What a card says while nobody knows what the recipe lacks. */
  unknown: string;
}) {
  const grid = useRef<HTMLUListElement>(null);
  const lines = useFoodLines(recipes, unknown, grid);
  return (
    // Fewer columns where more would leave no room for the words, as with large text. On a phone
    // the margins and paddings do not grow with the text, because it needs that room.
    <ul
      ref={grid}
      aria-label="Recipes"
      className="relative mx-[calc(min(1rem,5vw)-1rem)] grid grid-cols-[repeat(auto-fill,minmax(min(100%,10.75rem),1fr))] gap-3 md:mx-0 md:grid-cols-[repeat(auto-fill,minmax(min(100%,max(13rem,22%)),1fr))] md:gap-5"
    >
      {recipes.map((recipe) => (
        <li
          key={recipe.id}
          id={"recipe-" + recipe.id}
          data-turns
          hidden={!shown.has(recipe)}
          className="not-[[hidden]]:grid"
        >
          <RecipeCard recipe={recipe} food={lines.get(recipe.id) ?? ""} />
        </li>
      ))}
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
    // The browser skips a card that is not on the screen, and guesses its height until then.
    <Card
      opens
      tone={dishTone(drawing)}
      className="[contain-intrinsic-height:auto_14rem] [content-visibility:auto] md:[contain-intrinsic-height:auto_17rem]"
    >
      <div className="h-28 overflow-hidden md:h-40">
        <DishDrawing
          words={drawing}
          className="turns ml-[16%] w-full max-w-none"
        />
      </div>
      <div className="grid gap-1 p-3 max-md:px-[min(0.625rem,2.6vw)]">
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
            // These words cannot be fewer, so on a phone they come close to the edge. Their line is
            // as high as the others, because this answer comes after the card.
            status === "unsure" &&
              "max-md:-mr-2 max-md:text-xs max-md:leading-[calc(var(--leading-normal)*var(--text-sm))] max-md:tracking-title",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {food}
        </p>
      </div>
    </Card>
  );
}
