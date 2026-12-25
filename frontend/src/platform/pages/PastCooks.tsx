import { Link, useParams } from "react-router-dom";
import { PastCooks } from "../finish/PastCooks";
import type { SavedMeal } from "../mealApi";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useInside, usePageTitle } from "./address";
import { NotFound } from "./NotFound";
import { useRecipe } from "./Recipe";
import { useLoad } from "./useLoad";

const BODY = "mx-auto grid max-w-list gap-4 px-4 py-5 md:py-7";

/** The past cooks of the recipe in the address. */
export function RecipeCooks() {
  useDeviceTheme();
  usePageTitle("Past cooks");
  const { recipe, setRequest } = useRecipe();
  const { enter } = useInside();
  const page = "/recipes/" + encodeURIComponent(recipe.id);
  return (
    <main data-ui>
      <Band title="Past cooks">
        <Link
          to={page}
          className={buttonLook({
            className: "justify-self-start md:justify-self-end",
          })}
        >
          {recipe.document.title}
        </Link>
      </Band>
      <div className={BODY}>
        <PastCooks
          of={"recipe_id=" + encodeURIComponent(recipe.id)}
          recipe={{ id: recipe.id, archived: !!recipe.archived }}
          onPropose={(proposal) => {
            setRequest(proposal);
            enter(page + "/edit");
          }}
        />
      </div>
    </main>
  );
}

/** The past cooks of the saved meal in the address. */
export function MealCooks() {
  useDeviceTheme();
  usePageTitle("Past cooks");
  const { id = "" } = useParams();
  const page = "/meals/" + encodeURIComponent(id);
  const { state, data, error, again } = useLoad(
    (read) => read<SavedMeal>(page),
    { key: id },
  );
  if (state === "missing") return <NotFound />;
  return (
    <main data-ui>
      <Band title="Past cooks">
        {data && (
          <Link
            to={page}
            className={buttonLook({
              className: "justify-self-start md:justify-self-end",
            })}
          >
            {data.name}
          </Link>
        )}
      </Band>
      <div className={BODY}>
        {state === "loading" && <Loading words="Loading past cooks…" />}
        {error && (
          <Failed
            title="This meal could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {data && (
          <PastCooks key={id} of={"meal_id=" + encodeURIComponent(id)} />
        )}
      </div>
    </main>
  );
}
