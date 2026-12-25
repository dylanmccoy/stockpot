import type { Line, Recipe } from "../api";
import { FoodResolutionPanel } from "../FoodResolutionPanel";
import { Button } from "../parts/Button";
import { Sheet } from "../parts/Dialog";
import { QuickQuantity } from "../QuickQuantity";
import { SpanReviewPanel } from "../SpanReviewPanel";
import { readBefore, wellRead } from "./readLine";
import { sameScale } from "./servings";

/** What the server made of a line, in plain words. Nothing when it read all of it. */
function howRead(line: Line) {
  const { interpretation: read, unresolved } = line;
  if (readBefore(line))
    return "This line changed after it was read, so its amounts may be wrong. Check it in the editor.";
  // Such as a line that someone left open when they checked an import.
  if (unresolved && read?.requirements.length)
    return "Nobody was sure about this line, so it is not counted anywhere. If it is right, say so in the editor.";
  if (!read?.requirements.length)
    return "Nobody could read an amount and a food in this line, so it is not counted anywhere.";
  if (read.unresolved.length)
    return `A part of this line is not counted: ${read.unresolved
      .map((words) => `“${words}”`)
      .join(", ")}.`;
  return "";
}

/** Everything about one ingredient line: other units, which food it is and how it was read. */
export function IngredientSheet({
  recipe,
  line,
  scale,
  reading,
  open,
  onChange,
  onRefresh,
  onEdit,
  onClose,
  returnTo,
}: {
  recipe: Recipe;
  line: Line;
  /** What the page shows. The sheet itself is about the line as written. */
  scale: string;
  /** Leaves out what changes the recipe. */
  reading: boolean;
  open: boolean;
  /** Shows the recipe that a save here returned. */
  onChange: (recipe: Recipe) => void;
  /** Reads the recipe again. */
  onRefresh: () => void;
  /** Opens the editor at the line in this place. */
  onEdit: (place: number) => void;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  const problem = howRead(line);
  const place = recipe.document.ingredients.indexOf(line);
  const edit = () => onEdit(place);
  const about = { recipe, line, onChange, onEdit: edit, hideActions: reading };
  // Another revision has another reading of the line, so its tools start again.
  const key = recipe.revision_id + ":" + line.id;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={line.text}
      returnTo={returnTo}
    >
      {!sameScale(scale, "1") && (
        <p>
          Amounts here are for the recipe as written, not for the servings on
          the page.
        </p>
      )}
      {problem && <p>{problem}</p>}
      {problem && !reading && (
        <Button disabled={!!recipe.archived} onClick={edit}>
          Review ingredient
        </Button>
      )}
      {recipe.archived && <p>Unarchive the recipe first to change it.</p>}
      <div data-old className="grid gap-2">
        {wellRead(line) && (
          <QuickQuantity
            key={"units:" + key}
            line={line}
            index={place}
            recipe={recipe}
            onRefresh={onRefresh}
          />
        )}
        <FoodResolutionPanel key={"food:" + key} {...about} />
        <SpanReviewPanel key={"spans:" + key} {...about} />
      </div>
    </Sheet>
  );
}
