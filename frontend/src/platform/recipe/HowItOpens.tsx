import { Button } from "../parts/Button";
import { Problem } from "../parts/Section";
import { FORMAT_LABEL } from "../RecipeProse";
import type { RecipeView } from "./useRecipeView";

/** Saves whether this recipe, or every recipe, opens as text or as its diagram. */
export function HowItOpens({ view }: { view: RecipeView }) {
  const { shown, saved, busy, loadFailed, message } = view;
  const now = FORMAT_LABEL[shown];
  const why = busy
    ? "Saving…"
    : !saved
      ? loadFailed
        ? "Your saved view could not load, so saving is unavailable."
        : "Loading your saved view…"
      : [
          saved.forRecipe
            ? `Saved for this recipe: ${FORMAT_LABEL[saved.forRecipe]}.`
            : "No view saved for this recipe.",
          `Your default: ${FORMAT_LABEL[saved.usual]}.`,
          saved.forRecipe === shown &&
            `${now} is already saved for this recipe.`,
          saved.usual === shown && `${now} is already your default.`,
          shown !== saved.opens &&
            `Showing ${now} for this reading only. Reload restores your saved view.`,
        ]
          .filter(Boolean)
          .join(" ");
  return (
    <div data-ui className="grid justify-items-start gap-3">
      <p role="status">{why}</p>
      {message && <Problem>{message}</Problem>}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!saved || busy || saved.forRecipe === shown}
          onClick={() => view.saveForRecipe(shown)}
        >
          Save for this recipe
        </Button>
        <Button
          disabled={!saved || busy || saved.usual === shown}
          onClick={view.saveForAll}
        >
          Make this my default
        </Button>
        {saved?.forRecipe && (
          <Button disabled={busy} onClick={() => view.saveForRecipe(null)}>
            Clear saved view for this recipe
          </Button>
        )}
        {view.retry && (
          <Button disabled={busy} onClick={view.retry}>
            Retry save
          </Button>
        )}
        {loadFailed && (
          <Button onClick={() => void view.load()}>Reload preference</Button>
        )}
      </div>
    </div>
  );
}
