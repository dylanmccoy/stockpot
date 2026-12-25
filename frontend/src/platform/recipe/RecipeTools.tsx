import type { ReactNode } from "react";
import type { Recipe } from "../api";
import { ImageOrigin } from "../images/ImageOrigin";
import type { InterchangeFormat } from "../InterchangePanel";
import { MeasurementPanel } from "../MeasurementPanel";
import { useMode } from "../mode";
import { Button } from "../parts/Button";
import { More } from "../parts/More";
import { RecipePrint } from "../RecipePrintSheet";
import { RefreshPanel } from "../RefreshPanel";
import { CookingPanel } from "./CookingPanel";
import { HowItOpens } from "./HowItOpens";
import type { AmountsOnPage } from "./useAmounts";
import type { RecipeView } from "./useRecipeView";

const TITLES = {
  cook: "Cooking plan",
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
 * The tools of a recipe, below it. In chef mode only the last one that was opened shows, and one
 * that was open stays mounted, so its unsaved work stays. In dev mode all of them always stand here
 * (U05A-D7), but for the units, which open from the menu in both modes.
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
  cooking,
  onChange,
  onRefresh,
  onImport,
  onImage,
  onHistory,
  onEdit,
  onConvert,
  onInterchange,
  onLibrary,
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
  cooking: Omit<Parameters<typeof CookingPanel>[0], "recipe">;
  onChange: (recipe: Recipe) => void;
  onRefresh: () => void;
  onImport: (importId: string) => void;
  onImage: (imageId: string) => void;
  onHistory: () => void;
  onEdit: () => void;
  onConvert: () => void;
  onInterchange: (mode: "edit" | "export", format: InterchangeFormat) => void;
  onLibrary: () => void;
}) {
  const { dev } = useMode();
  const archived = !!recipe.archived;
  const { source_import_id, source_image_id } = recipe;
  const key = recipe.id + ":" + recipe.revision_id;
  const { shown } = amounts;
  const tool = (
    name: ToolName,
    applies: boolean,
    content: ReactNode,
    {
      alone = false,
      old = false,
    }: {
      /** It opens from the menu alone, in dev mode too. */
      alone?: boolean;
      /** It still has its old look, and says its own name. */
      old?: boolean;
    } = {},
  ) => {
    const always = dev && !alone;
    return (
      applies &&
      (always || opened.includes(name)) && (
        <div
          key={name}
          id={"recipe-tool-" + name}
          role="group"
          aria-label={TITLES[name]}
          tabIndex={-1}
          hidden={!always && open !== name}
          // Room to scroll its title to the top before it has loaded.
          className={
            "grid min-w-0 content-start gap-3" + (always ? "" : " min-h-dvh")
          }
        >
          {!(always && old) && (
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl font-bold">{TITLES[name]}</h2>
              {!always && (
                <Button look="bare" className="flex-none" onClick={onClose}>
                  Close
                </Button>
              )}
            </div>
          )}
          <div data-old={old ? "" : undefined} className="min-w-0">
            {content}
          </div>
        </div>
      )
    );
  };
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
      {tool("cook", true, <CookingPanel recipe={recipe} {...cooking} />, {
        old: true,
      })}
      {/* The browser's own print command needs it too. */}
      {dev || opened.includes("print") ? (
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
        { alone: true },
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
      {dev && (
        <div className="grid min-w-0 justify-items-start gap-2">
          <p>Revision {recipe.number}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={archived} onClick={onConvert}>
              Convert to engineering
            </Button>
            <Button onClick={onHistory}>History and lifecycle</Button>
            <Button disabled={archived} onClick={onEdit}>
              <span aria-hidden="true">✎ </span>Edit recipe
            </Button>
            <Button onClick={onLibrary}>Library</Button>
          </div>
          <More title="⋯ More recipe actions">
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={archived}
                onClick={() => onInterchange("edit", "yaml")}
              >
                Edit YAML / JSON
              </Button>
              <Button onClick={() => onInterchange("export", "yaml")}>
                Export YAML
              </Button>
              <Button onClick={() => onInterchange("export", "json")}>
                Export JSON
              </Button>
            </div>
          </More>
        </div>
      )}
    </div>
  );
}
