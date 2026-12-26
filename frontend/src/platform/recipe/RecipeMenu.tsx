import type { Ref } from "react";
import type { Recipe } from "../api";
import type { InterchangeFormat } from "../InterchangePanel";
import { useMode } from "../mode";
import { Button } from "../parts/Button";
import { Menu, MenuItem } from "../parts/Menu";
import type { ToolName } from "./RecipeTools";

export type MenuActions = {
  onEdit: () => void;
  onKitchen: () => void;
  /** Kitchen view cannot open yet, since its settings are on their way. */
  kitchenLater: boolean;
  /** Opens a tool below the recipe. */
  onTool: (tool: ToolName) => void;
  onPastCooks: () => void;
  onHistory: () => void;
  onPicture: () => void;
  onVariant: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onConvert: (prompt: boolean) => void;
  onInterchange: (mode: "edit" | "export", format: InterchangeFormat) => void;
};

/** What few need, behind “…”. A choice that this recipe can never use is left out. */
export function RecipeMenu({
  recipe,
  buttonRef,
  onEdit,
  onKitchen,
  kitchenLater,
  onTool,
  onPastCooks,
  onHistory,
  onPicture,
  onVariant,
  onArchive,
  onUnarchive,
  onConvert,
  onInterchange,
}: MenuActions & {
  recipe: Recipe;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  const { dev } = useMode();
  const archived = !!recipe.archived;
  const { source_import_id, source_image_id, document } = recipe;
  return (
    <Menu
      trigger={
        <Button ref={buttonRef} look="bare" icon aria-label="More actions">
          …
        </Button>
      }
    >
      <MenuItem disabled={archived} onClick={onEdit}>
        Edit recipe
      </MenuItem>
      <MenuItem onClick={() => onTool("print")}>Print</MenuItem>
      <MenuItem disabled={kitchenLater} onClick={onKitchen}>
        Kitchen view
      </MenuItem>
      <MenuItem onClick={() => onTool("cook")}>Change what I use</MenuItem>
      <MenuItem onClick={() => onTool("units")}>
        Units and measurements
      </MenuItem>
      {document.engineering?.complete && (
        <MenuItem onClick={() => onTool("opens")}>
          How this recipe opens
        </MenuItem>
      )}
      <MenuItem onClick={onPastCooks}>Past cooks</MenuItem>
      <MenuItem onClick={onHistory}>History</MenuItem>
      <MenuItem onClick={onPicture}>Change picture</MenuItem>
      <MenuItem disabled={archived} onClick={onVariant}>
        Make a variant
      </MenuItem>
      {source_import_id && !archived && (
        <MenuItem onClick={() => onTool("refresh")}>
          Check the web page again
        </MenuItem>
      )}
      {(source_import_id || source_image_id) && (
        <MenuItem onClick={() => onTool("source")}>Where it came from</MenuItem>
      )}
      {archived ? (
        <MenuItem onClick={onUnarchive}>Unarchive</MenuItem>
      ) : (
        <MenuItem onClick={onArchive}>Archive</MenuItem>
      )}
      {dev && (
        <>
          <MenuItem disabled={archived} onClick={() => onConvert(false)}>
            Convert to engineering
          </MenuItem>
          <MenuItem disabled={archived} onClick={() => onConvert(true)}>
            Prompt exchange
          </MenuItem>
          <MenuItem
            disabled={archived}
            onClick={() => onInterchange("edit", "yaml")}
          >
            Edit YAML / JSON
          </MenuItem>
          <MenuItem onClick={() => onInterchange("export", "yaml")}>
            Export YAML
          </MenuItem>
          <MenuItem onClick={() => onInterchange("export", "json")}>
            Export JSON
          </MenuItem>
        </>
      )}
    </Menu>
  );
}
