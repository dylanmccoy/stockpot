import { useSearchParams } from "react-router-dom";
import type { Recipe } from "../api";
import { InterchangePanel, type InterchangeFormat } from "../InterchangePanel";
import { Failed, Loading } from "../parts/States";
import { useInside } from "./address";
import { DevPage } from "./mode";
import { NotFound } from "./NotFound";
import { useRecipe } from "./Recipe";
import { ToolPage } from "./ToolPage";
import { useLoad } from "./useLoad";

type Way = "edit" | "export";

/** The recipe as YAML or JSON, to edit or to take along. `?format=json` picks JSON. */
export function RecipeText({ mode }: { mode: Way }) {
  const title = mode === "edit" ? "Edit as text" : "Export a recipe";
  return (
    <DevPage title={title}>
      <Text mode={mode} title={title} />
    </DevPage>
  );
}

function Text({ mode, title }: { mode: Way; title: string }) {
  const { leave } = useInside();
  const { recipe, show } = useRecipe();
  const [query] = useSearchParams();
  const format = query.get("format") === "json" ? "json" : "yaml";
  const address = "/recipes/" + recipe.id;
  const text = useLoad(
    (read) =>
      read<{
        format: InterchangeFormat;
        revision_id: string;
        content: string;
      }>(`${address}/export?format=${format}`),
    // Text that someone edits stays as it is when the recipe moves on.
    { key: mode === "export" ? format + recipe.revision_id : format },
  );
  if (text.state === "missing") return <NotFound />;
  if (text.state !== "ready")
    return (
      <ToolPage title={title}>
        {text.state === "failed" ? (
          <Failed
            title="This page could not load."
            onRetry={() => void text.again()}
          >
            <p>{text.error}</p>
          </Failed>
        ) : (
          <Loading words="Writing the recipe as text…" />
        )}
      </ToolPage>
    );
  return (
    <ToolPage title={title}>
      <InterchangePanel<Recipe>
        key={text.data.format + text.data.revision_id}
        mode={mode}
        initialFormat={text.data.format}
        initialContent={text.data.content}
        recipeId={recipe.id}
        // What this text was written from. The recipe may have been saved since.
        baseRevision={text.data.revision_id}
        recipeTitle={recipe.document.title}
        onSaved={(saved) => {
          show(saved);
          leave(address);
          return Promise.resolve();
        }}
        onCancel={() => leave(address)}
      />
    </ToolPage>
  );
}
