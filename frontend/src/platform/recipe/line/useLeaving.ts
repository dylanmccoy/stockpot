import { useRef } from "react";
import { servingsPlace } from "../PageBand";
import { toolPlace, type ToolName } from "../RecipeTools";

export type Elsewhere = ToolName | "servings";

/** Where the focus goes when the sheet of a line closes, if something in it led elsewhere on the page. */
export function useLeaving(onTool: (tool: ToolName) => void) {
  const where = useRef<Elsewhere | null>(null);
  return {
    /** The sheet was opened again, so it leads nowhere yet. */
    start: () => {
      where.current = null;
    },
    to: (place: Elsewhere) => {
      where.current = place;
      if (place !== "servings") onTool(place);
    },
    place: () =>
      where.current === "servings"
        ? servingsPlace()
        : where.current && toolPlace(where.current),
  };
}
