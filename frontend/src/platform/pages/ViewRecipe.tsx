import { RecipePage } from "../RecipePage";
import { useGo, useInside } from "./address";
import { Old } from "./Old";
import { useRecipe } from "./Recipe";
import { useReading } from "./useReading";
import { useVisit } from "./visit";

export function ViewRecipe() {
  const go = useGo();
  const { enter } = useInside();
  const { recipe, show, reload, error, setRequest } = useRecipe();
  const { plan, update } = useVisit();
  const { kitchen, controls } = useReading("recipe:" + recipe.id);
  const address = "/recipes/" + recipe.id;
  // A plan belongs to the revision it was made for.
  const planKey = recipe.id + ":" + recipe.revision_id;
  return (
    <Old title="Recipe">
      {error && <p role="alert">{error}</p>}
      {controls}
      <RecipePage
        key={recipe.id}
        recipe={recipe}
        kitchen={kitchen}
        plan={plan?.key === planKey ? plan.plan : null}
        onPlan={(shown) =>
          update({ plan: shown && { key: planKey, plan: shown } })
        }
        onCook={(id) => enter("/cooking/" + id)}
        onChange={show}
        onReload={() => void reload()}
        onOpen={(id) => go("/recipes/" + id)}
        onEdit={(request) => {
          setRequest(request ?? null);
          enter(address + "/edit");
        }}
        onConvert={() => enter(address + "/convert")}
        onHistory={() => enter(address + "/history")}
        onInterchange={(mode, format) =>
          enter(
            address +
              (mode === "edit" ? "/edit-text" : "/export") +
              "?format=" +
              format,
          )
        }
        onImport={(id) => go("/imports/" + id)}
        onImage={(id) => go("/images/" + id)}
        onLibrary={() => go("/recipes")}
      />
    </Old>
  );
}
