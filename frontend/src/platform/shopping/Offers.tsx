import type { ReactNode, RefObject } from "react";
import type { Reply } from "../api";
import { DishDrawing } from "../dish/DishDrawing";
import { useLoad } from "../pages/useLoad";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Chip, Chips } from "../parts/Chip";
import { plainName } from "../recipes/words";
import { useMedia } from "../useMedia";
import { listed } from "./lines";
import { useShoppingList } from "./ShoppingList";
import { useNextFocus } from "./useNextFocus";
import type { useOffers } from "./useOffers";

const NAMED = 3;
/** “Roast tomato soup”, or the first three of several and how many more. */
function recipesText(titles: string[]) {
  const more = titles.length - NAMED;
  return listed(
    more > 0 ? [...titles.slice(0, NAMED), `${more} more`] : titles,
  );
}

/** What else is worth buying, above the list. An offer goes at once when it is pressed. */
export function Offers({
  offers,
  title,
}: {
  offers: ReturnType<typeof useOffers>;
  /** Takes the focus once the last offer is gone. */
  title: RefObject<HTMLElement | null>;
}) {
  const { items, waiting, add } = useShoppingList();
  const { data, error, again } = offers;
  // The reply can be older than the list.
  const taken = new Set([
    ...(items ?? []).map((item) => item.food?.id),
    ...waiting.flatMap((each) =>
      each.kind === "add" ? each.items.map((item) => item.food_id) : [],
    ),
  ]);
  const free = <T extends { food: { id: string } }>(all: T[] = []) =>
    all.filter(({ food }) => !taken.has(food.id));
  const alsoBuy = free(data?.buy_too).slice(0, NAMED);
  const usual = free(data?.usual);
  const press = (
    { id, name }: { id: string; name: string },
    added_from: "buy_too" | "usual",
  ) => add([{ name, food_id: id, added_from }]);
  return (
    <>
      {alsoBuy.length > 0 && (
        <Card
          tone="notice"
          role="region"
          aria-label="Buy this too"
          className="grid gap-4 p-4"
        >
          {alsoBuy.map(({ food, recipes }) => (
            <Offer
              key={food.id}
              name={plainName(food.name)}
              recipe={recipes[0].id}
              title={title}
              onAdd={() => press(food, "buy_too")}
            >
              Then you can also make {recipesText(recipes.map((r) => r.title))}
            </Offer>
          ))}
        </Card>
      )}
      {usual.length > 0 && (
        <div className="grid gap-1">
          <p className="text-sm text-quiet">You usually buy</p>
          <Chips label="You usually buy">
            {usual.map(({ food }) => (
              <Usual
                key={food.id}
                title={title}
                onAdd={() => press(food, "usual")}
              >
                + {food.name}
              </Usual>
            ))}
          </Chips>
        </div>
      )}
      {error && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-quiet">
          What else to buy could not load.
          <Button look="inline" onClick={() => void again()}>
            Try again
          </Button>
        </p>
      )}
    </>
  );
}

type OfferProps = {
  title: RefObject<HTMLElement | null>;
  onAdd: () => void;
  children: ReactNode;
};
function Usual({ title, onAdd, children }: OfferProps) {
  const chip = useNextFocus<HTMLButtonElement>(title);
  return (
    <Chip ref={chip} onClick={onAdd}>
      {children}
    </Chip>
  );
}

function Offer({
  name,
  recipe,
  title,
  onAdd,
  children,
}: OfferProps & {
  name: string;
  /** The one that is drawn. */
  recipe: string;
}) {
  const offer = useNextFocus<HTMLDivElement>(title);
  // As theme.css sets `md:`.
  const desktop = useMedia("(min-width: 44rem)");
  return (
    <div ref={offer} className="flex flex-wrap items-center gap-4">
      {desktop && <Drawing key={recipe} recipe={recipe} />}
      <div className="grow basis-40">
        <h2 className="font-bold">Buy {name} too?</h2>
        <p className="text-sm text-quiet">{children}</p>
      </div>
      <Button look="main" aria-label={"Add " + name} onClick={onAdd}>
        Add
      </Button>
    </div>
  );
}

function Drawing({ recipe }: { recipe: string }) {
  const { data } = useLoad((read) =>
    read<Pick<Reply<"SummarizedRecipe">, "drawing">>(
      "/recipe-summaries/" + recipe,
    ),
  );
  return (
    <div className="h-14 w-16 flex-none overflow-hidden">
      {data && <DishDrawing words={data.drawing} className="w-full" />}
    </div>
  );
}
