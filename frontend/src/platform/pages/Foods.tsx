import { useState } from "react";
import { useLocation } from "react-router-dom";
import {
  DraftFood,
  FoodState,
  foodTitle,
  SearchCut,
  type FoodSearch,
} from "../Catalog";
import { Categories } from "../foods/Categories";
import { NeedsAttention } from "../foods/NeedsAttention";
import { RowLink } from "../foods/RowLink";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { More } from "../parts/More";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, usePageTitle } from "./address";
import { useLoad } from "./useLoad";
import { useVisit } from "./visit";

/** Finds a food, and lists what the household's recipes still need one for. */
export function Foods() {
  useDeviceTheme();
  usePageTitle("Foods");
  const go = useGo();
  const { foodSearch, update } = useVisit();
  const [query, setQuery] = useState(foodSearch);
  const [categories, setCategories] = useState(false);
  const { key } = useLocation();
  const [turn, setTurn] = useState(0);
  const { state, data, error, again } = useLoad(
    async (read) => {
      if (!foodSearch) return { asked: "", foods: [], foods_truncated: false };
      const found = await read<FoodSearch>(
        "/catalog/search?q=" + encodeURIComponent(foodSearch),
      );
      return found && { asked: foodSearch, ...found };
    },
    { key: [key, turn, foodSearch].join(" ") },
  );
  // Until the answer to the newest search is in, the last foods are not its answer.
  const found = data?.asked === foodSearch ? data : null;
  return (
    <main data-ui>
      <Band title="Foods">
        <form
          role="search"
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            update({ foodSearch: query.trim() });
            setTurn((count) => count + 1);
          }}
        >
          <Input
            label="Food name"
            className="min-w-[min(100%,10rem)] flex-1"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button type="submit" look="main">
            Find food
          </Button>
        </form>
      </Band>
      <div className="mx-auto grid max-w-text gap-8 px-4 py-5">
        {foodSearch && (
          <section aria-labelledby="found" className="grid gap-3">
            <h2 id="found" className="text-xl font-bold">
              Foods like “{foodSearch}”
            </h2>
            {!found && state !== "failed" && !error && (
              <Loading words="Looking for foods…" />
            )}
            {error && (
              <Failed
                title="The search did not work."
                onRetry={() => void again()}
              >
                <p>{error}</p>
              </Failed>
            )}
            {found && !found.foods.length && (
              <p role="status">No food has a name like that. You can add it.</p>
            )}
            {!!found?.foods.length && (
              <ul className="grid gap-2">
                {found.foods.map((food) => (
                  <li key={food.id}>
                    <RowLink
                      to={"/foods/" + encodeURIComponent(food.id)}
                      name={foodTitle(food)}
                    >
                      <FoodState state={food.state} />
                    </RowLink>
                  </li>
                ))}
              </ul>
            )}
            {found?.foods_truncated && <SearchCut shown={found.foods.length} />}
          </section>
        )}
        <div>
          <More title="Add a food">
            <DraftFood
              onCreated={(food) => go("/foods/" + encodeURIComponent(food.id))}
            />
          </More>
          <More
            title="Categories"
            onToggle={(e) => setCategories(e.currentTarget.open)}
          >
            {categories && <Categories />}
          </More>
        </div>
        <NeedsAttention />
      </div>
    </main>
  );
}
