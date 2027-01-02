import { useRef, useState } from "react";
import type { Line, Recipe } from "../api";
import { Tag } from "../parts/Tag";
import { planChanges } from "../planNotes";
import { Grouped } from "./Grouped";
import { IngredientSheet } from "./IngredientSheet";
import { totalOf, type PlannedLines as Plan } from "./lineTotal";
import { lineWords } from "./lineWords";
import type { Marks, Reasons } from "./marks";
import { servingsPlace } from "./PageBand";
import { toolPlace, type ToolName } from "./RecipeTools";
import { servingsText } from "./servings";
import { Mark, PlanNote, Words } from "./Words";

/** The same with and without the control, so that nothing moves when it comes. */
const room = "-mx-2 min-h-11 max-w-full px-2 py-2 ";

/** The words of one ingredient line, its marks and what the plan does with it. */
export function IngredientLine({
  line,
  document,
  plan,
  scale,
  servings,
  marks,
  onOpen,
}: {
  line: Line;
  document: Recipe["document"];
  /** The amounts for `scale`. Null shows the line as written. */
  plan: Plan | null;
  scale: string;
  servings: number | null;
  marks: string[];
  /** Opens more about the line. Without it the line is no control. */
  onOpen?: (from: HTMLElement) => void;
}) {
  const { parts, added } = lineWords(
    line,
    plan?.requirements?.filter((r) => r.ingredient_id === line.id) ?? null,
    scale,
    plan ? totalOf(document, plan, line) : undefined,
  );
  const words = <Words parts={parts} />;
  const changes = (plan && planChanges(plan).get(line.id!)) ?? [];
  return (
    <li className="flex flex-wrap items-center gap-x-3">
      {onOpen ? (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={(event) => onOpen(event.currentTarget)}
          className={
            room +
            "presses rounded-md text-left hover:bg-hover motion-safe:transition"
          }
        >
          {words}
        </button>
      ) : (
        <span className={room}>{words}</span>
      )}
      {line.optional && !/\boptional\b/i.test(line.text) && <Tag>Optional</Tag>}
      {marks.map((mark) => (
        <Mark key={mark}>{mark}</Mark>
      ))}
      {added.length > 0 && (
        <span className="basis-full pb-2 text-sm font-semibold">
          For {servingsText(scale, servings)}: {added.join(", ")}
        </span>
      )}
      {changes.map(({ text }) => (
        <span key={text} className="basis-full pb-2">
          <PlanNote>{text}</PlanNote>
        </span>
      ))}
    </li>
  );
}

/** The recipe's own ingredients for the servings on the page. A press on one opens its sheet. */
export function Ingredients({
  recipe,
  plan,
  scale,
  waiting,
  marks,
  reasons,
  opening,
  kitchen,
  sheet,
  onTool,
}: {
  recipe: Recipe;
  plan: Plan | null;
  scale: string;
  /** The amounts on the page are still for other servings. */
  waiting: boolean;
  marks: Marks;
  reasons: Reasons;
  /** Nothing can be pressed yet, so the lines are only words. */
  opening: boolean;
  /** Kitchen view is for reading, so the sheet of a line changes nothing there. */
  kitchen: boolean;
  /** What the sheet of a line needs besides the line. */
  sheet: Omit<
    Parameters<typeof IngredientSheet>[0],
    | "recipe"
    | "line"
    | "gone"
    | "plan"
    | "scale"
    | "waiting"
    | "reading"
    | "open"
    | "onClose"
    | "returnTo"
    | "reasons"
    | "onLeave"
  >;
  /** Opens a tool of the recipe, below it. */
  onTool: (tool: ToolName) => void;
}) {
  const { document } = recipe;
  // The line stays while its sheet closes.
  const [chosen, choose] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const from = useRef<HTMLElement>(null);
  /** Where the focus goes when the sheet closes, if something in it led there. */
  const leads = useRef<ToolName | "servings" | null>(null);
  const now = document.ingredients.find(
    (each) => each.id && each.id === chosen,
  );
  // Someone else can take the line out while its sheet is open, which then says so.
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  const line = now ?? (last?.id === chosen ? last : undefined);
  return (
    <section aria-label="Ingredients">
      <h2 className="pb-2 text-xl font-bold">Ingredients</h2>
      {!document.ingredients.length && (
        <p className="text-quiet">This recipe lists no ingredients.</p>
      )}
      <Grouped
        lines={document.ingredients}
        groups={document.ingredient_groups}
        list={(lines) => (
          <ul>
            {lines.map((each) => (
              <IngredientLine
                key={each.id}
                line={each}
                document={document}
                plan={plan}
                scale={scale}
                servings={document.servings ?? null}
                marks={marks([], each.id)}
                onOpen={
                  !each.id || opening
                    ? undefined
                    : (button) => {
                        from.current = button;
                        leads.current = null;
                        choose(each.id);
                        setOpen(true);
                      }
                }
              />
            ))}
          </ul>
        )}
      />
      {line && (
        <IngredientSheet
          {...sheet}
          recipe={recipe}
          line={line}
          gone={!now}
          plan={plan}
          scale={scale}
          waiting={waiting}
          reading={kitchen}
          open={open}
          reasons={reasons([], line.id)}
          onLeave={(to) => {
            leads.current = to;
            setOpen(false);
            if (to !== "servings") onTool(to);
          }}
          onClose={() => setOpen(false)}
          returnTo={() =>
            leads.current === "servings"
              ? servingsPlace()
              : leads.current
                ? toolPlace(leads.current)
                : from.current
          }
        />
      )}
    </section>
  );
}
