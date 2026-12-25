import type { Document, Recipe } from "../api";
import { CookPlanPanel } from "../CookPlanPanel";
import type { CookPlanView } from "./planView";

/**
 * What Cook opens: today the cooking plan, from which a cook starts. `cook` is the last press with
 * the scale on the page, as a new object for each press, or null while nobody pressed. U10 replaces
 * what is inside.
 */
export function CookingPanel({
  recipe,
  cook,
  onPlan,
  onCook,
  onPropose,
}: {
  recipe: Recipe;
  cook: { scale: string } | null;
  /** The plan in the panel, saved or not, or null once it is gone. */
  onPlan: (plan: CookPlanView | null) => void;
  /** Opens the cook that was started. */
  onCook: (id: string) => void;
  /** Opens the editor with a change that a reviewed cook suggested. */
  onPropose: (document: Document, reason: string) => void;
}) {
  return (
    <CookPlanPanel
      key={recipe.revision_id}
      recipe={recipe}
      cook={cook}
      onPlan={onPlan}
      onCook={onCook}
      onPropose={onPropose}
    />
  );
}
