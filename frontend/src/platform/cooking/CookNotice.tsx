import { Link } from "react-router-dom";
import type { Recipe } from "../api";
import { buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { servingsText } from "../recipe/servings";
import { pageOf } from "./cooks";
import { question } from "./presses";
import type { CookHere } from "./useCookHere";
import { useCooking } from "./useCooking";

/** What the last press came to, what got no answer, and an earlier recipe that still cooks. */
export function CookNotice({
  recipe,
  here: { cook, part, document, earlier },
}: {
  recipe: Recipe;
  here: CookHere;
}) {
  const { said, presses, sending } = useCooking();
  const words = said[recipe.id];
  const open = presses.filter(
    (press) => press.recipe === recipe.id && !sending.includes(press.name),
  );
  // The box stays, so that a screen reader hears what comes into it.
  return (
    <div data-ui role="status" className="empty:hidden print:hidden">
      {(!!words || !!open.length || earlier) && (
        <Card tone="notice" className="grid gap-2 px-4 py-3 font-semibold">
          {words && <p>{words}</p>}
          {open.map((press) => (
            <p key={press.name}>{question(press)}</p>
          ))}
          {earlier && cook && part && (
            <div className="flex flex-wrap items-center gap-3">
              <p className="grow basis-60">
                This recipe changed after cooking started. The cook follows the
                earlier one
                {/* Its own servings, because the change can be in those. */}
                {document &&
                  part.scale &&
                  `, for ${servingsText(part.scale, document.servings ?? null)}`}
              </p>
              <Link to={pageOf(cook)} className={buttonLook()}>
                Open the earlier one
              </Link>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
