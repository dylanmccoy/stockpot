import { useEffect, useState } from "react";
import { useInside } from "./address";
import { Old } from "./Old";
import { useRecipe } from "./Recipe";
import { RecipeDraft } from "./RecipeDraft";

export function EditRecipe() {
  const { leave } = useInside();
  const { recipe, show, reload, request, setRequest } = useRecipe();
  const [first] = useState(request);
  // Only once, or the next edit would start with it again.
  useEffect(() => setRequest(null), [setRequest]);
  return (
    <Old title="Edit a recipe">
      <RecipeDraft
        recipe={recipe}
        request={first}
        onSaved={show}
        onDone={() => leave("/recipes/" + recipe.id)}
        onPromoted={async () => {
          await reload();
          leave("/recipes/" + recipe.id);
        }}
      />
    </Old>
  );
}
