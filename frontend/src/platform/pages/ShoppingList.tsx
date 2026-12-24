import { useEffect, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import type { Recipe } from "../api";
import {
  GroceryDraftPanel,
  newest,
  type GroceryDraft,
} from "../GroceryDraftPanel";
import { dinnerOf } from "../GroceryMeal";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, usePageTitle } from "./address";
import { NotFound } from "./NotFound";
import { useLoad } from "./useLoad";

export function ShoppingList() {
  const { id = "" } = useParams();
  return <OpenList key={id} id={id} />;
}

function OpenList({ id }: { id: string }) {
  useDeviceTheme();
  usePageTitle("Shopping list");
  const go = useGo();
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const { state, data, error, again, set } = useLoad<{
    list: GroceryDraft;
    name: string;
  }>(async (read) => {
    const list = await read<GroceryDraft>(
      "/groceries/" + encodeURIComponent(id),
    );
    if (!list) return null;
    if (!list.recipe_id)
      return { list, name: (list.meal && dinnerOf(list.meal)) || "" };
    const recipe = await read<Recipe>("/recipes/" + list.recipe_id);
    return recipe && { list, name: recipe.document.title };
  });
  if (state === "missing") return <NotFound />;
  return (
    <main data-ui>
      <Band title={data?.name || "Shopping list"} />
      <div className="mx-auto grid max-w-text gap-4 px-4 py-5">
        {!data && (
          <Link
            to="/shopping"
            className={buttonLook({ className: "justify-self-start" })}
          >
            All shopping lists
          </Link>
        )}
        {state === "loading" && <Loading words="Loading the shopping list…" />}
        {error && (
          <Failed
            title="This shopping list could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {data && (
          <div data-old className="p-3">
            <GroceryDraftPanel
              initial={data.list}
              onChange={(list) => {
                // The panel reports a save also after someone left this page.
                if (!open.current) return;
                if (list) set({ ...data, list: newest(data.list, list) });
                else go("/shopping", { replace: true });
              }}
              onClose={() => go("/shopping")}
            />
          </div>
        )}
      </div>
    </main>
  );
}
