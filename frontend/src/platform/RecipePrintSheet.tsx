import { useEffect, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type { Document, Line, Recipe } from "./api";
import { layoutGraph } from "./diagram";
import {
  EngineeringTable,
  formatAmount,
  LineTags,
  useEngineeringRenderer,
  type PlanNote,
  type ScaledInput,
  UNRESOLVED,
} from "./EngineeringTable";
import { toNumber } from "./readableAmount";
import { planNotes } from "./planNotes";
import type { CookPlanView } from "./RecipeFormat";
import "./RecipePrintSheet.css";

type Format = "traditional" | "engineering";
const STAGES_PER_PART = 3;

type SheetProps = {
  document: Document;
  notes?: Map<string, PlanNote[]>;
  scaled: ScaledInput[] | null;
  scale: string;
};

/**
 * Print controls for one recipe. The sheet exists only while the browser is
 * printing, so printing and cancelling leave the page's state alone.
 */
export function RecipePrint({
  recipe,
  plan,
  planFailed,
  shown,
  rowOrder,
}: {
  recipe: Recipe;
  plan: CookPlanView | null;
  planFailed: boolean;
  /** The format on screen, offered until the reader picks another. */
  shown: Format;
  /** The reader's row order on screen, which the engineering sheet follows. */
  rowOrder?: string[];
}) {
  const [choice, setChoice] = useState<Format | null>(null);
  const [printing, setPrinting] = useState(false);
  const complete = !!recipe.document.engineering?.complete;
  const format = complete ? (choice ?? shown) : "traditional";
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
  const loading = !plan && !planFailed;
  return (
    <div className="print-controls">
      <label>
        Print format
        <select
          value={format}
          onChange={(e) => setChoice(e.target.value as Format)}
        >
          <option value="traditional">Traditional</option>
          <option value="engineering" disabled={!complete}>
            Engineering
          </option>
        </select>
      </label>
      <button
        type="button"
        disabled={loading}
        onClick={(e) => {
          // Touch browsers may not focus a tapped button; cancel should land here.
          e.currentTarget.focus();
          window.print();
        }}
      >
        Print
      </button>
      {!complete && (
        <p>Engineering print needs a complete engineering graph.</p>
      )}
      {loading && <p role="status">Loading your cooking plan for print…</p>}
      {printing && (
        <PrintSheet
          recipe={recipe}
          plan={plan}
          planFailed={planFailed}
          format={format}
          rowOrder={rowOrder}
        />
      )}
    </div>
  );
}

function PrintSheet({
  recipe,
  plan,
  planFailed,
  format,
  rowOrder,
}: {
  recipe: Recipe;
  plan: CookPlanView | null;
  planFailed: boolean;
  format: Format;
  rowOrder?: string[];
}) {
  const doc = recipe.document;
  const applies = plan?.revision_id === recipe.revision_id;
  const notes =
    plan && applies ? planNotes({ document: doc }, plan) : undefined;
  const props: SheetProps = {
    document: doc,
    notes,
    scaled: notes ? (plan!.engineering_inputs ?? null) : null,
    scale: (applies && plan?.scale) || "1",
  };
  const graph = doc.engineering;
  const stages =
    format === "engineering" && graph
      ? layoutGraph(
          graph,
          doc.ingredients.flatMap((l) => (l.id ? [l.id] : [])),
        ).columns
      : 0;
  const parts = Array.from(
    { length: Math.ceil(stages / STAGES_PER_PART) },
    (_, part) =>
      Array.from(
        { length: Math.min(STAGES_PER_PART, stages - part * STAGES_PER_PART) },
        (_, n) => part * STAGES_PER_PART + n,
      ),
  );
  const wide = stages >= STAGES_PER_PART;
  return createPortal(
    <div
      className={"print-sheet" + (wide ? " print-landscape" : "")}
      data-print-sheet=""
      data-orientation={wide ? "landscape" : "portrait"}
    >
      <h1>{doc.title}</h1>
      {!plan && (
        <p>
          Your cooking plan{" "}
          {planFailed ? "could not load" : "has not loaded yet"}, so this shows
          the recipe as written and the plan is not applied.
        </p>
      )}
      {plan && !applies && (
        <p>
          Your saved plan is for an earlier revision, so amounts show the recipe
          as written.
        </p>
      )}
      {format === "traditional" ? (
        <Traditional {...props} />
      ) : (
        <>
          {parts.map((columns) => (
            <EngineeringTable
              key={columns[0]}
              {...props}
              columns={columns}
              rowOrder={rowOrder}
              print
            />
          ))}
          <h2>Method</h2>
          <Lines
            lines={doc.steps}
            groups={doc.instruction_groups}
            ordered
            render={(step) => <Step step={step} />}
          />
        </>
      )}
      <LinkedUses {...props} />
    </div>,
    window.document.body,
  );
}

/** Ingredient or step lines under their group titles, as the recipe page lists them. */
function Lines({
  lines,
  groups = [],
  ordered,
  render,
}: {
  lines: Line[];
  groups?: Document["ingredient_groups"];
  ordered?: boolean;
  render: (line: Line) => React.ReactNode;
}) {
  const List = ordered ? "ol" : "ul";
  const known = new Set(groups.map((g) => g.id));
  const sections = [
    ...groups.map((g) => ({
      id: g.id,
      title: g.title,
      lines: lines.filter((l) => l.group === g.id),
    })),
    {
      id: null,
      title: null,
      lines: lines.filter((l) => !l.group || !known.has(l.group)),
    },
  ];
  return (
    <>
      {sections.map(
        (section) =>
          (section.title !== null || section.lines.length > 0) && (
            <div key={section.id ?? "ungrouped"}>
              {section.title !== null && <h3>{section.title}</h3>}
              <List>
                {section.lines.map((line) => (
                  <li key={line.id}>{render(line)}</li>
                ))}
              </List>
            </div>
          ),
      )}
    </>
  );
}

function Step({ step }: { step: Line }) {
  return (
    <>
      {step.text}
      {step.optional && <span className="optional-tag"> (optional)</span>}
    </>
  );
}

function Traditional({ document: doc, notes, scaled, scale }: SheetProps) {
  const r = useEngineeringRenderer({
    document: doc,
    notes,
    scaled,
    scale,
    print: true,
  });
  const graph = doc.engineering;
  const actions = graph?.actions ?? [];
  const action = (id: string) => actions.find((a) => a.id === id);
  // Reserved references, with the scaled amount the prose does not rewrite.
  const reserves = (graph?.complete ? r.links : []).flatMap((link) =>
    link.uses.map((use) => {
      const user = action(use.actionId)!;
      const input = user.inputs[use.position];
      const label =
        link.source === "output"
          ? actions
              .flatMap((a) => a.outputs)
              .find((o) => o.id === link.sourceId)?.label
          : r.lineText(link.sourceId);
      const amount = r.reserveAmount(user, input, use.position);
      const source = link.sourceActionId
        ? action(link.sourceActionId)
        : undefined;
      return {
        link,
        user,
        source,
        text: `[${link.reference}] ${label}${amount ? " · " + amount : ""}`,
      };
    }),
  );
  // As the server resolves a draft remainder: it needs a total, one remainder
  // use, and known uses that fit inside it. A plan's inputs already say so.
  const uncountable = (lineId: string) => {
    const total = graph?.totals.find((t) => t.ingredient_id === lineId);
    if (!total) return true;
    const uses = actions
      .flatMap((a) => a.inputs)
      .filter((i) => i.source === "ingredient" && i.source_id === lineId);
    const whole = toNumber(total.quantity);
    const known = uses.reduce(
      (sum, i) =>
        sum +
        (i.remainder
          ? 0
          : i.quantity !== undefined
            ? toNumber(i.quantity)
            : i.fraction !== undefined
              ? toNumber(i.fraction) * whole
              : 0),
      0,
    );
    return uses.filter((i) => i.remainder).length > 1 || known > whole + 1e-9;
  };
  const unresolved = (lineId: string) =>
    actions.flatMap((a) =>
      a.inputs.flatMap((input, position) =>
        input.source === "ingredient" &&
        input.source_id === lineId &&
        (r.amount(a, input, position) === UNRESOLVED ||
          (!scaled && input.remainder && uncountable(lineId)))
          ? [
              <div key={a.id + ":" + position}>
                {UNRESOLVED} · {a.label}
              </div>,
            ]
          : [],
      ),
    );
  return (
    <>
      {scale !== "1" && <p>Amounts for scale {scale}.</p>}
      <h2>Ingredients</h2>
      <Lines
        lines={doc.ingredients}
        groups={doc.ingredient_groups}
        render={(line) => {
          const changes = notes?.get(line.id!) ?? [];
          const omitted =
            changes.filter((c) => c.omitted).length >=
            Math.max(1, line.interpretation?.requirements.length ?? 0);
          return (
            <>
              <span data-omitted={omitted || undefined}>{line.text}</span>
              <LineTags line={line} />
              {changes.map((change) => (
                <span key={change.text} className="plan-note">
                  {"Plan: " + change.text}
                </span>
              ))}
              {reserves
                .filter(
                  (x) =>
                    x.link.source === "ingredient" &&
                    x.link.sourceId === line.id,
                )
                .map((x, n) => (
                  <div key={n}>
                    {x.text} to {x.user.label}
                  </div>
                ))}
              {!omitted && unresolved(line.id!)}
            </>
          );
        }}
      />
      <h2>Method</h2>
      {!doc.steps.length && <p>Incomplete recipe · Steps are missing.</p>}
      <Lines
        lines={doc.steps}
        groups={doc.instruction_groups}
        ordered
        render={(step) => (
          <>
            <Step step={step} />
            {reserves
              .filter((x) => x.source?.step_id === step.id)
              .map((x, n) => (
                <div key={"to" + n}>
                  {x.text} to {x.user.label}
                </div>
              ))}
            {reserves
              .filter((x) => x.user.step_id === step.id)
              .map((x, n) => (
                <div key={"from" + n}>
                  {x.text} from {x.source?.label ?? r.lineText(x.link.sourceId)}
                </div>
              ))}
          </>
        )}
      />
    </>
  );
}

function LinkedUses({ document: doc, scale }: SheetProps) {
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
