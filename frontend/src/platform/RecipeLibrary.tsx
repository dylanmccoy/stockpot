import type { RecipeSummary } from "./api";

export type LibraryPanel =
  "account" | "meals" | "catalog" | "stock" | "preferences" | "evaluations";

function groupRecipes(recipes: RecipeSummary[]) {
  const groups = new Map<string, { title: string; recipes: RecipeSummary[] }>();
  for (const recipe of recipes) {
    const id = recipe.family_id;
    const group = groups.get(id) ?? {
      title: recipe.family_title,
      recipes: [],
    };
    group.recipes.push(recipe);
    groups.set(id, group);
  }
  return [...groups.entries()];
}

type Props = {
  recipes: RecipeSummary[];
  includeArchived: boolean;
  onArchived: (include: boolean) => void;
  onPanel: (panel: LibraryPanel) => void;
  onResume: () => void;
  onOpen: (recipeId: string) => void;
  onNew: () => void;
  onImport: () => void;
  onImage: () => void;
  onInterchange: () => void;
};

export function RecipeLibrary({
  recipes,
  includeArchived,
  onArchived,
  onPanel,
  onResume,
  onOpen,
  onNew,
  onImport,
  onImage,
  onInterchange,
}: Props) {
  return (
    <section>
      <h2>Recipe library</h2>
      <button type="button" onClick={() => onPanel("meals")}>
        Meals
      </button>
      <button type="button" onClick={onResume}>
        Resume cooking
      </button>
      <button type="button" onClick={() => onPanel("catalog")}>
        Food catalog
      </button>
      <button type="button" onClick={() => onPanel("stock")}>
        Food stock
      </button>
      <button type="button" onClick={() => onPanel("preferences")}>
        Learning preferences
      </button>
      <button type="button" onClick={() => onPanel("evaluations")}>
        Evaluation runs
      </button>
      <button type="button" onClick={() => onPanel("account")}>
        Account
      </button>
      <label>
        <input
          type="checkbox"
          checked={includeArchived}
          onChange={(e) => onArchived(e.target.checked)}
        />{" "}
        Show archived recipes
      </label>
      <button onClick={onNew}>New recipe</button>
      <button onClick={onImport}>Import recipe</button>
      <button type="button" onClick={onImage}>
        Recipe from an image
      </button>
      <details className="secondary-actions">
        <summary>⋯ Advanced import</summary>
        <button onClick={onInterchange}>Import YAML / JSON</button>
      </details>
      {groupRecipes(recipes).map(([id, group]) => (
        <section key={id}>
          {(group.recipes.length > 1 ||
            group.recipes[0].source_revision_id) && (
            <h3>{group.title} family</h3>
          )}
          <ul>
            {group.recipes.map((r) => (
              <li key={r.id}>
                <button onClick={() => onOpen(r.id)}>
                  {r.title}
                  {r.archived ? " (archived)" : ""}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
