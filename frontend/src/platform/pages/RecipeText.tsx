import { useSearchParams } from "react-router-dom";
import type { Recipe } from "../api";
import { InterchangePanel, type InterchangeFormat } from "../InterchangePanel";
import { useInside } from "./address";
import { Old, OldState } from "./Old";
import { useRecipe } from "./Recipe";
import { useLoad } from "./useLoad";

/** The recipe as YAML or JSON, to edit or to take along. `?format=json` picks JSON. */
export function RecipeText({ mode }: { mode: "edit" | "export" }) {
  const { leave } = useInside();
  const { recipe, show } = useRecipe();
  const [query] = useSearchParams();
  const format = query.get("format") === "json" ? "json" : "yaml";
  const address = "/recipes/" + recipe.id;
  const title = mode === "edit" ? "Edit as text" : "Export a recipe";
  const text = useLoad(
    (read) =>
      read<{ format: InterchangeFormat; content: string }>(
        `${address}/export?format=${format}`,
      ),
    { key: format },
  );
  if (text.state !== "ready")
    return (
      <OldState
        title={title}
        words="Writing the recipe as text…"
        {...text}
        onRetry={() => void text.again()}
      />
    );
  return (
    <Old title={title}>
      <InterchangePanel<Recipe>
        key={text.data.format}
        mode={mode}
        initialFormat={text.data.format}
        initialContent={text.data.content}
        recipeId={recipe.id}
        baseRevision={recipe.revision_id}
        recipeTitle={recipe.document.title}
        onSaved={(saved) => {
          show(saved);
          leave(address);
          return Promise.resolve();
        }}
        onCancel={() => leave(address)}
      />
    </Old>
  );
}
