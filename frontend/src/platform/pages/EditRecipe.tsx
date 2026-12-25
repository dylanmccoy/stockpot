import { useEffect, useState } from "react";
import { Band } from "../parts/Band";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useInside, usePageTitle } from "./address";
import { useRecipe } from "./Recipe";
import { RecipeDraft } from "./RecipeDraft";

export function EditRecipe() {
  useDeviceTheme();
  usePageTitle("Edit a recipe");
  const { leave } = useInside();
  const { recipe, show, reload, request, setRequest } = useRecipe();
  const [first] = useState(request);
  // Only once, or the next edit would start with it again.
  useEffect(() => setRequest(null), [setRequest]);
  return (
    <main data-ui>
      <Band title="Edit recipe" />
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
    </main>
  );
}
