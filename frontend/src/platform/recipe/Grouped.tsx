import type { ReactNode } from "react";
import type { Document, Line } from "../api";
import { sectionsOf } from "../recipeDocument";

/** Ingredients or steps in the order of the recipe, under the titles of their sections. */
export function Grouped({
  lines,
  groups,
  list,
}: {
  lines: Line[];
  groups: Document["ingredient_groups"];
  /** Draws one list. */
  list: (lines: Line[]) => ReactNode;
}) {
  return sectionsOf(lines, groups).map(({ title, from, lines }) => (
    <div
      key={from}
      // Lines without a section are no longer part of the one above them.
      className={!title && from ? "mt-3 border-t border-line pt-3" : undefined}
    >
      {title && <h3 className="pt-2 pb-1 font-bold">{title}</h3>}
      {list(lines)}
    </div>
  ));
}
