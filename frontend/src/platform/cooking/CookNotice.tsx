import { Link } from "react-router-dom";
import type { Recipe } from "../api";
import { buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { servingsText } from "../recipe/servings";
import { pageOf } from "./cooks";
import { question } from "./presses";
import type { StepNote } from "./tappedStep";
import type { CookHere } from "./useCookHere";
import { useCooking } from "./useCooking";

/** What the last press came to, what got no answer, and an earlier recipe that still cooks. */
export function CookNotice({
  recipe,
  here: { cook, part, document, earlier },
  note,
}: {
  recipe: Recipe;
  here: CookHere;
  /** What belongs beside a step that is not on the screen, such as while the diagram is. */
  note: StepNote | null;
}) {
  const { said, saidAt, presses, sending, taps } = useCooking();
  const words = note?.words || (saidAt[recipe.id] ? "" : said[recipe.id]);
  // The question about a tapped step stands beside it.
  const open = presses.filter(
    ({ recipe: of, name }) =>
      of === recipe.id &&
      !sending.includes(name) &&
      !taps.some((tap) => tap.name === name),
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
