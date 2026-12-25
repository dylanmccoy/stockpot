import type { Document, Recipe } from "../api";
import { CookPlanPanel } from "../CookPlanPanel";
import type { CookPlanView } from "./planView";

/**
 * The cooking plan, behind the menu: a cook that starts here has its choices, which the button Cook
 * leaves out. `cook` is the last time it was opened with the scale on the page, as a new object for
 * each time, or null while nobody did. U11A takes it away.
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
