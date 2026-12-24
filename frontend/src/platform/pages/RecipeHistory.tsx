import { HistoryPanel } from "../HistoryPanel";
import { useGo, useInside } from "./address";
import { Old } from "./Old";
import { useRecipe } from "./Recipe";
import { useVisit } from "./visit";

export function RecipeHistory() {
  const go = useGo();
  const { leave } = useInside();
  const { recipe, show } = useRecipe();
  const { saved } = useVisit();
  const close = () => leave("/recipes/" + recipe.id);
  return (
    <Old title="Recipe history">
      <HistoryPanel
        key={recipe.id + recipe.revision_id + String(recipe.archived)}
        recipe={recipe}
        onChange={(changed) => {
          if (changed.id === recipe.id) {
            show(changed);
            return close();
          }
          // A copy, which is a recipe of its own.
          saved.current = changed;
          go("/recipes/" + changed.id);
        }}
        onRemoved={() => go("/recipes", { replace: true })}
        onClose={close}
        onOpen={(id) => go("/recipes/" + id)}
      />
    </Old>
  );
}
