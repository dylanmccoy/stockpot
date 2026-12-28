import { Band } from "../parts/Band";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, usePageTitle } from "./address";
import { RecipeDraft } from "./RecipeDraft";
import { useVisit } from "./visit";

export function NewRecipe() {
  useDeviceTheme();
  usePageTitle("New recipe");
  const go = useGo();
  const visit = useVisit();
  return (
    <main data-ui>
      <Band title="New recipe" />
      <RecipeDraft
        recipe={null}
        onSaved={(saved, more) => {
          visit.saved.current = { ...saved, tags: [] };
          // It has a page of its own now, and its draft went along.
          go("/recipes/" + saved.id + (more ? "/edit" : ""), {
            replace: true,
          });
        }}
        onDone={(saved) => saved ?? go("/recipes")}
        onPromoted={() => Promise.resolve()}
      />
    </main>
  );
}
