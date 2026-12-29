import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  FoodKnowledge,
  FoodState,
  foodTitle,
  stockLine,
  type Detail,
} from "../Catalog";
import { FoodMerge } from "../FoodMerge";
import { PastMerges, type Ending } from "../FoodMergeUndo";
import { FoodNames } from "../foods/FoodNames";
import { Relationships } from "../foods/Relationships";
import { RowLink } from "../foods/RowLink";
import { Band } from "../parts/Band";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { Problem, Section } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { MODES } from "../stock/words";
import { usePanelRequest } from "../usePanelRequest";
import { usePageTitle } from "./address";
import { useModeOnPage } from "./mode";
import { NotFound } from "./NotFound";
import { useLoad } from "./useLoad";

/** The food at an address. A food that was merged opens as the one that was kept. */
export function Food() {
  const { id } = useParams();
  // Another food starts anew, so a late reply never shows on it.
  return <OneFood key={id} id={id!} />;
}

const pathOf = (id: string) => "/catalog/foods/" + encodeURIComponent(id);
type Ended = { how: Ending; foods: Detail[]; count: number };

function OneFood({ id }: { id: string }) {
  useDeviceTheme();
  usePageTitle("Food");
  const { dev, waiting } = useModeOnPage();
  const { state, data, error, again } = useLoad((read) =>
    read<Detail>(pathOf(id)),
  );
  const ending = usePanelRequest();
  /** The two foods of a merge that was undone or split here. */
  const [ended, setEnded] = useState<Ended | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  /** How often a merge here, or its end, put something else on the page. */
  const [turns, setTurns] = useState(0);
  // The button that had the focus is gone by then. Before the new page is drawn, Safari would lose
  // the scroll to the heading when the page gets shorter.
  useEffect(() => {
    if (turns) heading.current?.focus();
  }, [turns]);
  if (state === "missing") return <NotFound />;

  /** The food was merged into another one, which now stands at this address. */
  const showMerged = () =>
    void again().then(() => {
      setEnded(null);
      setTurns((last) => last + 1);
    });
  const showParted = (source: string, survivor: string, how: Ending) =>
    void ending.run(async () => {
      const [first, second] = await Promise.all([
        ending.read<Detail>(pathOf(source)),
        ending.read<Detail>(pathOf(survivor)),
      ]);
      if (!first || !second) return;
      await again();
      setEnded((last) => ({
        how,
        foods: [first, second],
        count: (last?.count ?? 0) + 1,
      }));
      setTurns((last) => last + 1);
    });

  return (
    <main data-ui>
      <Band title={data ? foodTitle(data) : "Food"} titleRef={heading}>
        <div className="flex flex-wrap items-center gap-3 md:justify-end">
          {data && <FoodState state={data.state} />}
          {data?.state === "draft" && <Approve food={data} onSaved={again} />}
          <Link to="/foods" className={buttonLook()}>
            All foods
          </Link>
        </div>
      </Band>
      <div className="mx-auto grid max-w-text gap-4 px-4 py-5">
        {(state === "loading" || (data && waiting)) && (
          <Loading words="Loading this food…" />
        )}
        {error && (
          <Failed
            title="This food could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {ending.error && <Problem>{ending.error}</Problem>}
        {data?.merged_from && (
          <Card role="status" tone="notice" className="p-4">
            {data.merged_from.name} was merged into this food. Its stock is
            below.
          </Card>
        )}
        {ended && <Parted {...ended} here={data?.id} />}
        {data && !waiting && (
          <>
            <Section title="In stock">
              <StockList food={data} />
              <FoodKnowledge knowledge={data.knowledge} />
            </Section>
            <FoodNames key={"names " + data.id} food={data} onSaved={again} />
            <Section title="Recipes with this food">
              <Link
                to={"/recipes?food=" + encodeURIComponent(data.id)}
                className={buttonLook()}
              >
                Find recipes with {foodTitle(data)}
              </Link>
              {data.recipes.length ? (
                <ul className="grid w-full gap-2">
                  {data.recipes.map((recipe) => (
                    <li key={recipe.id}>
                      <RowLink
                        to={"/recipes/" + encodeURIComponent(recipe.id)}
                        name={recipe.title}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No recipe uses it.</p>
              )}
            </Section>
            <Relationships
              key={"relations " + data.id}
              food={data}
              dev={dev}
              onSaved={again}
            />
            <Section title="The same food twice?">
              <FoodMerge
                key={"merge " + data.id + ended?.count}
                food={data}
                dev={dev}
                onMerged={showMerged}
              />
              <PastMerges
                key={"past " + data.id + ended?.count}
                food={data}
                onUndone={showParted}
              />
            </Section>
          </>
        )}
      </div>
    </main>
  );
}

function StockList({ food }: { food: Detail }) {
  const stock = food.knowledge?.stock ?? [];
  if (food.mode === "always" || food.mode === "untracked")
    return <p>{MODES[food.mode]}.</p>;
  if (!stock.length) return <p>No stock.</p>;
  return (
    <ul className="grid gap-1">
      {stock.map((balance, n) => (
        <li key={n}>{stockLine(balance)}</li>
      ))}
    </ul>
  );
}

function Approve({
  food,
  onSaved,
}: {
  food: Detail;
  onSaved: () => Promise<void>;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const approve = () =>
    run(async () => {
      if (await write(pathOf(food.id) + "/approve", "POST", {}))
        await onSaved();
    });
  return (
    <>
      <Button
        look="main"
        busy={busy && "Saving…"}
        onClick={() => void approve()}
      >
        Approve food
      </Button>
      {error && <Problem>{error}</Problem>}
    </>
  );
}

/** Both foods, right after their merge ended. */
function Parted({ how, foods, here }: Ended & { here?: string }) {
  return (
    <section aria-label={"Foods after the " + how}>
      <Card tone="good" className="grid gap-3 p-4">
        <p role="status">
          The merge was {how === "split" ? "split" : "undone"}. These are two
          foods again.
        </p>
        {foods.map((food) => (
          <section
            key={food.id}
            aria-label={food.name}
            className="grid justify-items-start gap-1"
          >
            <h2 className="font-bold">{foodTitle(food)}</h2>
            <StockList food={food} />
            {food.id !== here && (
              <Link
                to={"/foods/" + encodeURIComponent(food.id)}
                className={buttonLook()}
              >
                Open {foodTitle(food)}
              </Link>
            )}
          </section>
        ))}
      </Card>
    </section>
  );
}
