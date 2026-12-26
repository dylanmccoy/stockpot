import { useMemo, type ReactNode } from "react";
import type { Totals } from "./mealApi";
import { combineMeal, type CombinedMeal } from "./mealGraph";
import { Amounts, PartProse, remarksOf } from "./MealProse";
import { Method, type RecipeFormatName as Format } from "./RecipeProse";
import {
  PrintControls,
  PrintPage,
  PrintTables,
  stagesOf,
} from "./RecipePrintSheet";
import "./MealPrintSheet.css";

/**
 * Prints the dinner on screen: every dish it includes, each with one copy of every batch it
 * links to, whatever the reader has collapsed.
 */
export function MealPrint({
  title,
  unsaved,
  plan,
  blocked,
  names,
  shown,
}: {
  title: string;
  /** What the plan on screen has that the saved meal lacks, in words, or nothing. */
  unsaved: string;
  /** The plan on screen, or null while there is none to print. */
  plan: Totals | null;
  /** Why there is no plan to print. */
  blocked: string;
  names: Record<string, string>;
  shown: Format;
}) {
  // One graph per dish, so its name can head every page and no table is needed twice.
  const dishes = useMemo(
    () =>
      (plan?.dishes ?? []).map((dish) => ({
        dish,
        meal: combineMeal({ ...plan!, dishes: [dish] }, names, {
          by: "component",
          serve: false,
        }),
      })),
    [plan, JSON.stringify(names)], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const parts = dishes.flatMap(({ meal }) => meal.parts);
  return (
    <PrintControls
      shown={shown}
      incomplete={
        !plan || parts.some((part) => part.drawn)
          ? null
          : "No dish has a finished diagram, so only the recipes can be printed."
      }
      waiting={plan ? null : blocked}
      sheet={(format) =>
        !plan ? (
          <PrintPage>
            <h1>{title}</h1>
            <p>{blocked}</p>
          </PrintPage>
        ) : (
          <PrintPage
            stages={
              format === "engineering"
                ? Math.max(...dishes.map(({ meal }) => stagesOf(meal.document)))
                : 0
            }
          >
            <h1>{title}</h1>
            {unsaved && <p>{unsaved}</p>}
            <Amounts parts={parts} />
            {plan.expansion.problem && (
              <p>
                Too many recipes are linked here, or linked too deeply, so no
                linked recipe is printed.
              </p>
            )}
            {plan.dishes.some((dish) =>
              dish.uses?.some((use) => use.supply && use.supply.stored !== "0"),
            ) && (
              <p>
                Portions from stock are planned only. Nothing is reserved or
                taken from stock.
              </p>
            )}
            {dishes.map(({ dish, meal }) =>
              format === "engineering" ? (
                <EngineeringDish
                  key={dish.dish_id}
                  name={names[dish.dish_id] ?? dish.title}
                  meal={meal}
                />
              ) : (
                meal.parts.map((part) => (
                  <Section key={part.key} title={part.owner}>
                    <PartProse part={part} level={3} />
                  </Section>
                ))
              ),
            )}
          </PrintPage>
        )
      }
    />
  );
}

/** Only the header of a table repeats when a browser breaks it across pages. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <table role="presentation" className="print-section">
      <thead>
        <tr>
          <th>
            <h2>{title}</h2>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>{children}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** The diagram of a dish with its batches, then every step in full. */
function EngineeringDish({ name, meal }: { name: string; meal: CombinedMeal }) {
  return (
    <>
      {meal.parts.some((part) => part.drawn) && (
        <PrintTables
          title={name}
          document={meal.document}
          scaled={meal.scaled}
          notes={meal.notes}
          scope={{ ...meal.scope, remarks: remarksOf(meal.portions, false) }}
        />
      )}
      {meal.parts.map((part) => (
        <Section key={part.key} title={part.owner}>
          {part.drawn ? (
            <Method
              document={part.document}
              stepNotes={part.stepNotes}
              level={3}
            />
          ) : (
            <PartProse part={part} level={3} />
          )}
        </Section>
      ))}
    </>
  );
}
