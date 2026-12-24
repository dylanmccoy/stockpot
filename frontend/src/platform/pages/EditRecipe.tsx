import { useEffect, useState } from "react";
import { useGo, useInside } from "./address";
import { Old } from "./Old";
import { useRecipe } from "./Recipe";
import { RecipeDraft } from "./RecipeDraft";

export function EditRecipe() {
  const go = useGo();
  const { leave } = useInside();
  const { recipe, show, request, setRequest } = useRecipe();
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
        onPromoted={(id) => go("/recipes/" + id, { replace: true })}
      />
    </Old>
  );
}
