import { useGo } from "./address";
import { Old } from "./Old";
import { RecipeDraft } from "./RecipeDraft";
import { useVisit } from "./visit";

export function NewRecipe() {
  const go = useGo();
  const visit = useVisit();
  return (
    <Old title="New recipe">
      <RecipeDraft
        recipe={null}
        onSaved={(saved, more) => {
          visit.saved.current = saved;
          // It has a page of its own now, and its draft went along.
          go("/recipes/" + saved.id + (more ? "/edit" : ""), {
            replace: true,
          });
        }}
        onDone={(saved) => saved ?? go("/recipes")}
        onPromoted={() => Promise.resolve()}
      />
    </Old>
  );
}
