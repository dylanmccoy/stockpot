import type { ReactNode } from "react";
import type { Document, Line } from "../api";

/** Ingredients or steps under the titles of their groups. Those of no group come last. */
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
  const known = new Set(groups?.map((group) => group.id));
  const others = lines.filter((line) => !line.group || !known.has(line.group));
  return (
    <>
      {groups?.map((group) => (
        <div key={group.id}>
          <h3 className="pt-2 pb-1 font-bold">{group.title}</h3>
          {list(lines.filter((line) => line.group === group.id))}
        </div>
      ))}
      {others.length > 0 && list(others)}
    </>
  );
}
