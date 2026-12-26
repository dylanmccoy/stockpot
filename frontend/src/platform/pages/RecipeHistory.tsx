import { Link } from "react-router-dom";
import { HistoryPanel } from "../HistoryPanel";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { say } from "../parts/Toast";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, useInside, usePageTitle } from "./address";
import { useRecipe } from "./Recipe";
import { useVisit } from "./visit";

/** The versions of the recipe in the address. */
export function RecipeHistory() {
  useDeviceTheme();
  usePageTitle("Recipe history");
  const go = useGo();
  const { leave, leaveBoth } = useInside();
  const { recipe, show, reload, error } = useRecipe();
  const { saved } = useVisit();
  const page = "/recipes/" + encodeURIComponent(recipe.id);
  const { title } = recipe.document;
  return (
    <main data-ui>
      <Band title="History">
        <Link
          to={page}
          className={buttonLook({
            className: "justify-self-start md:justify-self-end",
          })}
        >
          {title}
        </Link>
      </Band>
      <div className="mx-auto grid max-w-list gap-5 px-4 py-5 md:py-7">
        <HistoryPanel
          recipe={recipe}
          reloadError={error}
          onReload={() => void reload()}
          onChange={show}
          onBack={(next, from) => {
            show(next);
            say(`Version ${from.number} is back`);
            leave(page);
          }}
          onVariant={(made) => {
            // A recipe of its own.
            saved.current = made;
            go("/recipes/" + encodeURIComponent(made.id));
          }}
          onRemoved={(already) => {
            say(`“${title}” ${already ? "was gone already" : "was removed"}`);
            leaveBoth(page, "/recipes");
          }}
        />
      </div>
    </main>
  );
}
