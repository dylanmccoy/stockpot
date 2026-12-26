import { useEffect, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import type { Document, Recipe } from "./api";
import { layoutGraph } from "./diagram";
import {
  EngineeringTable,
  type EngineeringReadingProps,
} from "./EngineeringTable";
import { formatAmount } from "./planAmounts";
import { planNotes } from "./planNotes";
import { Button } from "./parts/Button";
import { Select } from "./parts/Field";
import { readsSize } from "./recipe/lineWords";
import { sameScale, servingsText } from "./recipe/servings";
import { stepSentence, stepsAt } from "./recipe/stepsAt";
import type { AmountsOnPage } from "./recipe/useAmounts";
import {
  FORMAT_LABEL,
  Method,
  RecipeProse,
  type ProseProps,
  type RecipeFormatName as Format,
} from "./RecipeProse";
import "./RecipePrintSheet.css";

type Line = Document["ingredients"][number];

const STAGES_PER_PART = 3;

/**
 * Chooses a print format and prints. The sheet exists only while the browser is
 * printing, so printing and cancelling leave the page's state alone.
 */
export function PrintControls({
  shown,
  incomplete,
  waiting,
  sheet,
}: {
  /** The format on screen, offered until the reader picks another. */
  shown: Format;
  /** Why there is no engineering sheet, or null. */
  incomplete: string | null;
  /** Why Print has to wait, or null. The browser's own command still prints `sheet`. */
  waiting: string | null;
  sheet: (format: Format) => ReactNode;
}) {
  const [choice, setChoice] = useState<Format | null>(null);
  const [printing, setPrinting] = useState(false);
  const format = incomplete ? "traditional" : (choice ?? shown);
  useEffect(() => {
    // Also covers the browser's own print command.
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);
  return (
    <div data-ui className="print-controls grid justify-items-start gap-3">
      <Select
        label="Print format"
        value={format}
        onChange={(e) => setChoice(e.target.value as Format)}
        hint={incomplete}
      >
        <option value="traditional">{FORMAT_LABEL.traditional}</option>
        <option value="engineering" disabled={!!incomplete}>
          {FORMAT_LABEL.engineering}
        </option>
      </Select>
      <Button
        look="main"
        disabled={!!waiting}
        onClick={(e) => {
          // Touch browsers may not focus a tapped button; cancel should land here.
          e.currentTarget.focus();
          window.print();
        }}
      >
        Print
      </Button>
      {waiting && <p role="status">{waiting}</p>}
      {printing && sheet(format)}
    </div>
  );
}

/** How many phases the table of a document has. */
export const stagesOf = ({ engineering, ingredients }: Document) =>
  engineering
    ? layoutGraph(
        engineering,
        ingredients.flatMap((l) => (l.id ? [l.id] : [])),
      ).columns
    : 0;

/** What the browser prints instead of the page. It turns the paper when a table is wide. */
export function PrintPage({
  stages = 0,
  children,
}: {
  /** The phases of the longest table, or none. */
  stages?: number;
  children: ReactNode;
}) {
  const wide = stages >= STAGES_PER_PART;
  return createPortal(
    <div
      className={"print-sheet" + (wide ? " print-landscape" : "")}
      data-print-sheet=""
      data-orientation={wide ? "landscape" : "portrait"}
    >
      {children}
    </div>,
    window.document.body,
  );
}

/** One engineering table, split into parts that fit the width of the paper. */
export function PrintTables(props: EngineeringReadingProps) {
  const stages = stagesOf(props.document);
  const parts = Array.from(
    { length: Math.ceil(stages / STAGES_PER_PART) },
    (_, part) =>
      Array.from(
        { length: Math.min(STAGES_PER_PART, stages - part * STAGES_PER_PART) },
        (_, n) => part * STAGES_PER_PART + n,
      ),
  );
  return (
    <>
      {parts.map((columns) => (
        <EngineeringTable key={columns[0]} {...props} columns={columns} print />
      ))}
    </>
  );
}

/** Print controls for one recipe. */
export function RecipePrint({
  recipe,
  amounts,
  shown,
  rowOrder,
}: {
  recipe: Recipe;
  /** What the page shows, which the sheet follows. */
  amounts: Pick<AmountsOnPage, "shown" | "plan">;
  shown: Format;
  /** The reader's row order on screen, which the engineering sheet follows. */
  rowOrder?: string[];
}) {
  return (
    <PrintControls
      shown={shown}
      incomplete={
        recipe.document.engineering?.complete
          ? null
          : "This recipe has no finished diagram, so only the recipe can be printed."
      }
      waiting={
        amounts.plan.waiting ? "Loading your cooking plan for print…" : null
      }
      sheet={(format) => (
        <PrintSheet
          recipe={recipe}
          amounts={amounts}
          format={format}
          rowOrder={rowOrder}
        />
      )}
    />
  );
}

/**
 * The document and the plan as the sheet has them. A number that is the size of one piece, as in
 * “9-inch pie crust”, stays as it is, and the line says so. The plan counts it, so that goes.
 */
function onPaper(
  { document }: Recipe,
  { plan, scale }: AmountsOnPage["shown"],
) {
  const picked = new Map(
    plan?.requirements?.map(({ id, selection }) => [id, selection.choice_id]),
  );
  /** For each food of a line, by its ID, whether its number is a size. */
  const read = ({ text, interpretation }: Line) =>
    (interpretation?.requirements ?? []).map(({ id, choices }) => {
      const taken = choices.find((each) => each.id === picked.get(id ?? ""));
      return { id, size: readsSize(text, taken ?? choices[0]) };
    });
  const needs = new Set(
    document.ingredients
      .flatMap(read)
      .flatMap((each) => (each.size ? each.id : [])),
  );
  const sizes = new Set(
    document.ingredients
      .filter((line) => read(line).some(({ size }) => size))
      .flatMap(({ id }) => id ?? []),
  );
  const own = sameScale(scale, "1");
  const unscaled = (line: Line) =>
    read(line).every(({ size }) => size)
      ? " (not scaled)"
      : " (only partly scaled)";
  return {
    sizes,
    doc: {
      ...document,
      ingredients: document.ingredients.map((line) =>
        !own && line.id && sizes.has(line.id)
          ? { ...line, text: line.text + unscaled(line) }
          : line,
      ),
    },
    plan: plan && {
      ...plan,
      requirements: plan.requirements?.map((each) =>
        needs.has(each.id) ? { ...each, display: "" } : each,
      ),
    },
  };
}

function PrintSheet({
  recipe,
  amounts: { shown, plan: saved },
  format,
  rowOrder,
}: {
  recipe: Recipe;
  amounts: Pick<AmountsOnPage, "shown" | "plan">;
  format: Format;
  rowOrder?: string[];
}) {
  const { scale } = shown;
  const { doc, plan, sizes } = onPaper(recipe, shown);
  const notes = plan ? planNotes(recipe, plan) : undefined;
  const at = stepsAt(recipe.document, { ...shown, plan });
  const props: ProseProps = {
    document: doc,
    notes,
    scaled: notes ? (plan!.engineering_inputs ?? null) : null,
    scale,
    changedResults: plan?.changed_results,
    sizes,
    stepText: (step) => stepSentence(at(step)),
  };
  return (
    <PrintPage stages={format === "engineering" ? stagesOf(doc) : 0}>
      <h1>{doc.title}</h1>
      <p>For {servingsText(scale, doc.servings ?? null)}</p>
      {saved.stale ? (
        <p>
          The recipe changed after you saved your cooking plan, so the plan is
          not applied.
        </p>
      ) : (
        (saved.failed || saved.waiting) && (
          <p>
            Your cooking plan{" "}
            {saved.failed ? "could not load" : "has not loaded yet"}, so the
            plan is not applied.
          </p>
        )
      )}
      {format === "traditional" ? (
        <>
          <RecipeProse {...props} />
        </>
      ) : (
        <>
          <PrintTables {...props} rowOrder={rowOrder} />
          <Method document={doc} stepText={props.stepText} />
        </>
      )}
      <LinkedUses {...props} />
    </PrintPage>
  );
}

function LinkedUses({ document: doc, scale }: ProseProps) {
  if (!doc.components?.length) return null;
  return (
    <section>
      <h2>Linked recipes</h2>
      <ul>
        {doc.components.map((use) => {
          const action = doc.engineering?.actions.find(
            (a) => a.id === use.action_id,
          );
          return (
            <li key={use.id}>
              {use.amount
                ? formatAmount(use.amount, use.unit, scale)
                : "Amount unresolved"}
              {" · " + use.label}
              {action ? " for " + action.label : ""}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
