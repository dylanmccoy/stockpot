/** A recipe as its author wrote it, with what a plan changes beside each line. On screen and on paper. */
import type { ReactNode } from "react";
import type { Document, Line } from "./api";
import {
  AS_WRITTEN,
  LineTags,
  UNRESOLVED,
  useEngineeringRenderer,
  type PlanNote,
  type ScaledInput,
} from "./EngineeringTable";
import { toNumber } from "./readableAmount";

export type RecipeFormatName = "traditional" | "engineering";
export const FORMAT_LABEL: Record<RecipeFormatName, string> = {
  traditional: "Recipe",
  engineering: "Diagram",
};

export type ProseProps = {
  document: Document;
  notes?: Map<string, PlanNote[]>;
  scaled: ScaledInput[] | null;
  scale: string;
  /** The results `scaled` leaves unresolved. */
  changedResults?: string[];
  /** What the plan changes in the foods a step names, by step. */
  stepNotes?: Map<string, string[]>;
  /** Lines whose number is the size of one piece, by ID. It is no amount, so none is shown. */
  sizes?: ReadonlySet<string>;
  /** A step for the servings shown. Left out, the steps are as the author wrote them. */
  stepText?: (step: Line) => string;
  /** The heading level of “Ingredients” and “Method”. Group titles are one below. */
  level?: 2 | 3 | 4 | 5;
};

/** Ingredient or step lines under their group titles, as the recipe page lists them. */
function Lines({
  lines,
  groups = [],
  ordered,
  level,
  render,
}: {
  lines: Line[];
  groups?: Document["ingredient_groups"];
  ordered?: boolean;
  level: number;
  render: (line: Line) => ReactNode;
}) {
  const List = ordered ? "ol" : "ul";
  const Title = `h${level + 1}` as "h3";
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
              {section.title !== null && <Title>{section.title}</Title>}
              <List>
                {section.lines.map((line, i) => (
                  <li key={line.id ?? i}>{render(line)}</li>
                ))}
              </List>
            </div>
          ),
      )}
    </>
  );
}

const PlanLine = ({ text }: { text: string }) => (
  <span className="plan-note">{"Plan: " + text}</span>
);

/** Every step in full. `more` follows a step, for what its handoffs need. */
export function Method({
  document: doc,
  stepNotes,
  stepText = (step) => step.text,
  level = 2,
  more,
}: Pick<ProseProps, "document" | "stepNotes" | "stepText" | "level"> & {
  more?: (step: Line) => ReactNode;
}) {
  const Title = `h${level}` as "h2";
  return (
    <>
      <Title>Method</Title>
      {!!stepNotes?.size && <p className="as-written">{AS_WRITTEN}</p>}
      {!doc.steps.length && <p>Incomplete recipe · Steps are missing.</p>}
      <Lines
        lines={doc.steps}
        groups={doc.instruction_groups}
        ordered
        level={level}
        render={(step) => (
          <>
            {stepText(step)}
            {step.optional && <span className="optional-tag"> (optional)</span>}
            {step.id &&
              stepNotes
                ?.get(step.id)
                ?.map((text, i) => <PlanLine key={i} text={text} />)}
            {more?.(step)}
          </>
        )}
      />
    </>
  );
}

export function RecipeProse({
  lineExtra,
  ...props
}: ProseProps & {
  /** Follows an ingredient line, such as the state of its stock. */
  lineExtra?: (line: Line) => ReactNode;
}) {
  const {
    document: doc,
    notes,
    scaled,
    scale,
    changedResults,
    stepNotes,
    sizes,
    level = 2,
  } = props;
  const Title = `h${level}` as "h2";
  // Prose has no controls, so it reads as the sheet does.
  const r = useEngineeringRenderer({
    document: doc,
    notes,
    scaled,
    scale,
    changedResults,
    sizes,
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
        note:
          link.source === "output" ? r.resultNote(link.sourceId, amount) : null,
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
      <Title>Ingredients</Title>
      <Lines
        lines={doc.ingredients}
        groups={doc.ingredient_groups}
        level={level}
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
                <PlanLine key={change.text} text={change.text} />
              ))}
              {lineExtra?.(line)}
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
      <Method
        document={doc}
        stepNotes={stepNotes}
        stepText={props.stepText}
        level={level}
        more={(step) => (
          <>
            {reserves
              .filter((x) => x.source?.step_id === step.id)
              .map((x, n) => (
                <div key={"to" + n}>
                  {x.text} to {x.user.label}
                  {x.note && <PlanLine text={x.note} />}
                </div>
              ))}
            {reserves
              .filter((x) => x.user.step_id === step.id)
              .map((x, n) => (
                <div key={"from" + n}>
                  {x.text} from {x.source?.label ?? r.lineText(x.link.sourceId)}
                  {x.note && <PlanLine text={x.note} />}
                </div>
              ))}
          </>
        )}
      />
    </>
  );
}
