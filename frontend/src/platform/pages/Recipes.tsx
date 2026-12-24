import { useLocation } from "react-router-dom";
import type { RecipeSummary } from "../api";
import { Failed, Loading } from "../parts/States";
import { RecipeLibrary } from "../RecipeLibrary";
import { useGo } from "./address";
import { useModeOnPage } from "./mode";
import { Old } from "./Old";
import { useLoad } from "./useLoad";
import { useVisit } from "./visit";

export function Recipes() {
  const go = useGo();
  const { key: at } = useLocation();
  const { archived, update } = useVisit();
  const { waiting } = useModeOnPage();
  const { state, data, error, again } = useLoad(
    async (read) => {
      const reply = await read<{ recipes: RecipeSummary[] }>(
        "/recipes" + (archived ? "?include_archived=true" : ""),
      );
      return reply?.recipes ?? null;
    },
    // Pressing Recipes again looks again.
    { key: at + String(archived) },
  );
  return (
    <Old title="Recipes">
      <RecipeLibrary
        recipes={(!waiting && data) || []}
        includeArchived={archived}
        onArchived={(include) => update({ archived: include })}
        onPanel={(panel) => go("/" + panel)}
        onOpen={(id) => go("/recipes/" + id)}
        onNew={() => go("/recipes/new")}
        onImport={() => go("/imports")}
        onImage={() => go("/images")}
        onInterchange={() => go("/recipes/import-text")}
      >
        {(waiting || state === "loading") && (
          <Loading words="Loading your recipes…" />
        )}
        {error && (
          <Failed
            title="Your recipes could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {!waiting && state === "ready" && !data.length && (
          <p>
            {archived
              ? "No recipes yet."
              : "No recipes to show. Archived recipes are hidden."}
          </p>
        )}
      </RecipeLibrary>
    </Old>
  );
}
