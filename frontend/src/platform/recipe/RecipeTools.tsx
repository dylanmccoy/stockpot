import type { ReactNode } from "react";
import type { Recipe } from "../api";
import { ImageOrigin } from "../images/ImageOrigin";
import { MeasurementPanel } from "../MeasurementPanel";
import { Button } from "../parts/Button";
import { RecipePrint } from "../RecipePrintSheet";
import { RefreshPanel } from "../RefreshPanel";
import { HowItOpens } from "./HowItOpens";
import type { AmountsOnPage } from "./useAmounts";
import type { RecipeView } from "./useRecipeView";

const TITLES = {
  cook: "Change what I use",
  print: "Print",
  units: "Units and measurements",
  opens: "How this recipe opens",
  refresh: "Check the web page again",
  source: "Where it came from",
};
export type ToolName = keyof typeof TITLES;

/** Where a tool stands on the page, to put the focus there. */
export const toolPlace = (tool: ToolName) =>
  document.getElementById("recipe-tool-" + tool);

/**
 * The tools of a recipe, below it. Only the last one that was opened from the menu shows, and one
 * that was open stays mounted, so its unsaved work stays.
 */
export function RecipeTools({
  recipe,
  opened,
  open,
  onClose,
  amounts,
  view,
  rowOrder,
  hidden,
  used,
  onChange,
  onRefresh,
  onImport,
  onImage,
}: {
  recipe: Recipe;
  /** Every tool that was opened since the page came. */
  opened: ToolName[];
  /** The one that shows. */
  open: ToolName | null;
  onClose: () => void;
  amounts: AmountsOnPage;
  view: RecipeView;
  /** The reader's order of rows, which the printed diagram follows. */
  rowOrder: string[];
  /** Kitchen view hides them all. */
  hidden: boolean;
  /** Where to change what the recipe uses. */
  used: ReactNode;
  onChange: (recipe: Recipe) => void;
  onRefresh: () => void;
  onImport: (importId: string) => void;
  onImage: (imageId: string) => void;
}) {
  const archived = !!recipe.archived;
  const { source_import_id, source_image_id } = recipe;
  const key = recipe.id + ":" + recipe.revision_id;
  const { shown } = amounts;
  const tool = (name: ToolName, applies: boolean, content: ReactNode) =>
    applies &&
    opened.includes(name) && (
      <div
        key={name}
        id={"recipe-tool-" + name}
        role="group"
        aria-label={TITLES[name]}
        tabIndex={-1}
        hidden={open !== name}
        // Room to scroll its title to the top before it has loaded.
        className="grid min-h-dvh min-w-0 content-start gap-3"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-bold">{TITLES[name]}</h2>
          <Button look="bare" className="flex-none" onClick={onClose}>
            Close
          </Button>
        </div>
        <div className="min-w-0">{content}</div>
      </div>
    );
  const print = (
    <RecipePrint
      recipe={recipe}
      amounts={amounts}
      shown={view.shown}
      rowOrder={rowOrder}
    />
  );
  return (
    <div hidden={hidden} className="grid gap-5">
      {tool("cook", true, used)}
      {/* The browser's own print command needs it too. */}
      {opened.includes("print") ? (
        tool("print", true, print)
      ) : (
        <div hidden>{print}</div>
      )}
      {tool(
        "units",
        true,
        <MeasurementPanel
          key={"measure:" + key}
          recipe={recipe}
          scale={shown.scale}
          onRefresh={onRefresh}
        />,
      )}
      {tool(
        "opens",
        !!recipe.document.engineering?.complete,
        <HowItOpens view={view} />,
      )}
      {tool(
        "refresh",
        !!source_import_id && !archived,
        <RefreshPanel
          key={"refresh:" + recipe.id}
          recipe={recipe}
          onChange={onChange}
          onRefresh={onRefresh}
        />,
      )}
      {tool(
        "source",
        !!source_import_id || !!source_image_id,
        <div className="grid justify-items-start gap-3">
          {source_import_id && (
            <>
              <p>
                It came from an import, which keeps the original text and what
                was changed in it.
              </p>
              <Button onClick={() => onImport(source_import_id)}>
                Open the import
              </Button>
            </>
          )}
          {source_image_id && (
            <ImageOrigin
              key={source_image_id}
              id={source_image_id}
              onOpen={() => onImage(source_image_id)}
            />
          )}
        </div>,
      )}
    </div>
  );
}
