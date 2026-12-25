import type { ReactNode } from "react";
import type { EngineeringAction, EngineeringInput, Line } from "./api";
import type { EngineeringReadingProps, Reader } from "./EngineeringTable";
import type { Kind, Layout } from "./diagram";
import { AS_WRITTEN } from "./LineTags";
import { Button } from "./parts/Button";
import { Chip } from "./parts/Chip";
import { Tag } from "./parts/Tag";
import { exact, mixed } from "./recipe/exact";
import { stepSentence } from "./recipe/stepsAt";
import { PlanNote, Words } from "./recipe/Words";
import { StockLine } from "./StockLine";

const KIND_TEXT: Record<Kind, string> = {
  prep: "Preparation",
  combine: "Combining",
  heat: "Heat",
  rest: "Rest",
  finish: "Finish",
};
/** What every part of a diagram gets: what to draw, and what `useEngineeringRenderer` knows of it. */
export type Drawn = { r: Reader; props: EngineeringReadingProps };

const Note = ({ children }: { children: ReactNode }) => (
  <span className="block">
    <PlanNote>{children}</PlanNote>
  </span>
);

/** The minutes that are known, as in “2 min + 10 min waiting”, and the heat. */
function timeWords({
  active_minutes,
  passive_minutes,
  temperature,
}: EngineeringAction) {
  const minutes = (raw: string | undefined, after = "") =>
    raw === undefined || !/[1-9]/.test(raw)
      ? []
      : [mixed(exact(raw)) + " min" + after];
  return [
    [...minutes(active_minutes), ...minutes(passive_minutes, " waiting")].join(
      " + ",
    ),
    temperature,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One end of a result or line that a later step also uses. A press goes to the other end. */
function Reference({
  r,
  link,
  use,
  from,
}: {
  r: Reader;
  link: Reader["links"][number];
  use: { actionId: string; position: number };
  from: "source" | "use";
}) {
  const other =
    from === "source"
      ? r.labelOf(use.actionId)
      : link.sourceActionId
        ? r.labelOf(link.sourceActionId)
        : r.lineText(link.sourceId, "ingredient");
  const current = r.referenceSelected(link, use);
  const words = `[${link.reference}] ${from === "source" ? "to" : "from"} ${other}`;
  return (
    <Button
      look={current ? "main" : "plain"}
      {...{
        ["data-reference-" + from]:
          `${link.source}:${link.sourceId}:${use.actionId}:${use.position}`,
      }}
      aria-current={current || undefined}
      aria-label={words}
      onClick={() => r.activateReference(link, use, from)}
    >
      {words}
    </Button>
  );
}

/**
 * The words of an ingredient line: for the servings on the page if the diagram has them, or else
 * as written. `share` is what one step takes of a line that several share.
 */
function LineWords({
  r,
  props: { lineAt },
  line,
  share,
}: Drawn & { line: Line; share?: { amount: string | null } | null }) {
  const omitted = r.isOmitted(line);
  if (!lineAt)
    return <span data-omitted={omitted || undefined}>{line.text}</span>;
  const { parts } = lineAt(line);
  if (omitted)
    return <s className="line-through">{stepSentence({ parts, notes: [] })}</s>;
  if (!share) return <Words parts={parts} />;
  return (
    <>
      {share.amount && (
        <>
          <b className="font-bold text-accent">{share.amount}</b>
          {" of "}
        </>
      )}
      {stepSentence({ parts, notes: [] })}
      {!share.amount && " · amount unknown"}
    </>
  );
}

/** Whether a line names several foods, as in “10 g salt and pepper”. */
const holdsSeveral = (line: Line) =>
  (line.interpretation?.requirements.length ?? 0) > 1;

/** An ingredient line at the step that takes it, with what the plan does to it there. */
function LineTaken({
  r,
  props,
  line,
  action,
  input,
  position,
  alone,
}: Drawn & {
  line: Line;
  action: EngineeringAction;
  input: EngineeringInput;
  position: number;
  /** Nothing else on the page says more about the line. */
  alone: boolean;
}) {
  if (props.lineAt) {
    const share = r.shareOf(action, input, position);
    const { added, notes } = props.lineAt(line);
    // A share of another food is measured in that food.
    const changes = props.notes?.get(line.id!) ?? [];
    const swapped =
      !!share?.amount && !!changes[0]?.food && !holdsSeveral(line);
    return (
      <>
        <LineWords
          {...{ r, props, line }}
          share={swapped || r.isOmitted(line) ? null : share}
        />
        {line.optional && !/\boptional\b/i.test(line.text) && (
          <>
            {" "}
            <Tag>Optional</Tag>
          </>
        )}
        {added.map((text) => (
          <span key={text} className="block text-sm font-semibold">
            {text}
          </span>
        ))}
        {notes.map((text) => (
          <Note key={text}>
            {swapped
              ? `${share.amount} of ${text.replace(/^Approximately/, "approximately")}`
              : text}
          </Note>
        ))}
      </>
    );
  }
  // The planned amount stands beside the words of the recipe. A line of several foods has a note
  // for each, which its row or the list below has already unless the step is all there is.
  const all = props.notes?.get(line.id!) ?? [];
  const several = holdsSeveral(line);
  const note = several ? undefined : all[0];
  const amount = r.displayQty(
    r.amount(action, input, position),
    line.text,
    !!note,
  );
  return (
    <>
      {amount && (
        <>
          <b className="font-bold text-accent">{amount}</b>
          {" · "}
        </>
      )}
      <LineWords {...{ r, props, line }} />
      {note && <Note>{note.text}</Note>}
      {alone &&
        several &&
        all.map(({ text }) => <Note key={text}>{text}</Note>)}
      {alone && <Stock {...{ props, line }} />}
    </>
  );
}

/** What stock covers of a line, while the reader asks for it. */
const Stock = ({ props, line }: { props: Drawn["props"]; line: Line }) =>
  props.scope?.stock
    ?.get(line.id!)
    ?.map((text, i) => <StockLine key={i} words={text} />);

/** What the servings add to the words of a line, and what the cook's plan changes. */
function Changes({ props, line }: { props: Drawn["props"]; line: Line }) {
  const { added, notes } = props.lineAt?.(line) ?? {
    added: [],
    notes: (props.notes?.get(line.id!) ?? []).map(({ text }) => text),
  };
  return (
    <>
      {added.map((text) => (
        <span key={text} className="block text-sm font-semibold">
          {text}
        </span>
      ))}
      {notes.map((text) => (
        <Note key={text}>{text}</Note>
      ))}
    </>
  );
}

/** Words, and a control at the end of their row or below them. */
const BESIDE = "flex flex-wrap items-center justify-between gap-x-2 gap-y-1";

/** A need that a line already shows is told only to who cannot see that line. */
const TOLD = {
  /** The step right above it in every layout. */
  above: "sr-only",
  /** Joined by a line while branches stand side by side. In one column it needs its words. */
  joined: "py-1.5 @min-[17rem]:sr-only",
  apart: "",
};

/** Everything a step needs: ingredient lines, results of other steps and steps to wait for. */
function needsOf(
  { r, props }: Drawn,
  action: EngineeringAction,
  told: (id: string) => keyof typeof TOLD,
  inTable: boolean,
) {
  const tools = props.tools ?? true;
  const step = (id: string) => {
    // Everything meets where a meal is served, so there the dishes are enough.
    const number = props.scope?.points.has(action.id) ? null : r.numberOf(id);
    return number ? ` (step ${number})` : "";
  };
  const need = (key: string, words: ReactNode, how: keyof typeof TOLD) => ({
    how,
    item: (
      <li key={key} className={"px-3 py-0.5 leading-snug " + TOLD[how]}>
        {words}
      </li>
    ),
  });
  const makers = new Set<string>();
  const taken = action.inputs.flatMap((input, position) => {
    const link = r.linkForUse(action.id, position);
    const reference = tools && link && (
      <div className="pt-1">
        <Reference
          {...{ r, link }}
          use={{ actionId: action.id, position }}
          from="use"
        />
      </div>
    );
    if (input.source === "output") {
      const from = r.producerOf.get(input.source_id) ?? "";
      const amount = r.reserveAmount(action, input, position);
      const note = r.resultNote(input.source_id, amount);
      makers.add(from);
      return [
        need(
          "use:" + position,
          <>
            {(r.outputs.get(input.source_id)?.label ?? "Result") +
              " from " +
              r.labelOf(from, action.id)}
            {amount && " · " + amount}
            {note && <Note>{note}</Note>}
            {step(from)}
            {reference}
          </>,
          amount || reference ? "apart" : told(from),
        ),
      ];
    }
    const line = r.ingredients.find((each) => each.id === input.source_id);
    // In a table the ingredient has a row of its own, unless its group is closed.
    const hidden = !!line && r.collapsedGroupOf.has(line.id!);
    const shared = !!props.lineAt && !!r.shareOf(action, input, position);
    if (!line) return [];
    const taken = (
      <LineTaken
        {...{ r, props, line, action, input, position }}
        alone={!tools && !inTable}
      />
    );
    // Its row shows it, but only who sees the table knows which rows a step covers.
    if (inTable && !hidden && !link && !shared)
      return [need("in:" + position, taken, "above")];
    return [
      need(
        "in:" + position,
        <>
          <div className={BESIDE}>
            <span>{taken}</span>
            {tools && (
              <Chip
                chosen={
                  r.selection?.kind === "ingredient" &&
                  r.selection.id === line.id
                }
                aria-label={`Trace ${line.text} (${r.lineTag(line.id!)}) from ${action.label}`}
                onClick={() => r.traceFromAction(line.id!)}
              >
                {hidden ? "Trace · collapsed" : "Trace"}
              </Chip>
            )}
          </div>
          {reference}
        </>,
        "apart",
      ),
    ];
  });
  const waits = (r.layout?.parents.get(action.id) ?? [])
    .filter((id) => !makers.has(id))
    .map((id) =>
      need(
        "after:" + id,
        `After ${r.labelOf(id, action.id)}${step(id)}`,
        // The rows of a table lead from step to step only where food does.
        inTable ? "apart" : told(id),
      ),
    );
  const remarks = (props.scope?.remarks.get(action.id) ?? []).map((text, i) =>
    need("remark:" + i, text, "apart"),
  );
  return [...taken, ...waits, ...remarks];
}

/** What opens under the name of a step: its full words, tool, cue and results. */
function FullStep({ r, props, action }: Drawn & { action: EngineeringAction }) {
  const { scope } = props;
  const { kind } = r.natureOf(action);
  const notes = scope?.stepNotes?.get(action.step_id);
  const facts = [
    kind && ["Kind of work", KIND_TEXT[kind]],
    action.equipment && ["Use", action.equipment],
    action.cue && ["Look for", action.cue],
  ].filter((fact) => !!fact);
  return (
    <div className="grid gap-2 bg-soft px-3 py-2 text-left">
      <p>{r.shownStep(action.step_id)}</p>
      {scope?.stepNotes?.has(action.step_id) && (
        <div className="text-sm">{AS_WRITTEN}</div>
      )}
      {notes?.map((text, i) => (
        <Note key={i}>{text}</Note>
      ))}
      <ul className="text-sm empty:hidden">
        {facts.map(([name, text]) => (
          <li key={name}>
            {name}: {text}
          </li>
        ))}
        {action.outputs.map((output) => {
          const amount = r.resultAmount(output);
          const note = r.resultNote(output.id, amount);
          return (
            <li key={output.id}>
              Makes: {output.label}
              {amount && " · " + amount}
              {note && <Note>{note}</Note>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * One step: what it needs, then its number, name and time. A press on the name opens the rest.
 * In a table it has only number, name and time, since its row and column say what it needs.
 */
export function DiagramStep({
  r,
  props,
  id,
  told,
  inTable = false,
}: Drawn & {
  id: string;
  /** How the step that `need` names is shown already. */
  told: (need: string) => keyof typeof TOLD;
  inTable?: boolean;
}) {
  const { scope, onSelect, tools = true } = props;
  const action = r.actionById.get(id)!;
  const number = r.numberOf(id);
  const time = scope?.points.has(id) ? "" : timeWords(action);
  const traced = r.traced.has(id);
  const needs = needsOf({ r, props }, action, told, inTable);
  const references = tools
    ? action.outputs.flatMap((output) => {
        const link = r.linkForOutput(output.id);
        return (link?.uses ?? []).map((use) => (
          <Reference
            key={`${output.id}:${use.actionId}:${use.position}`}
            {...{ r, use }}
            link={link!}
            from="source"
          />
        ));
      })
    : [];
  const bar =
    "flex min-h-11 items-center gap-2 px-3 py-2 leading-snug " +
    (inTable ? "justify-center text-center" : "bg-band");
  const name = (
    <>
      {number !== null && (
        <span className="grid size-7 flex-none place-items-center rounded-round bg-card text-sm font-bold">
          {number}{" "}
        </span>
      )}
      <span className="min-w-0">
        <h4 className="font-bold">{action.label}</h4>
        {r.ownerOf(id) && (
          <span className="block text-sm">{r.ownerOf(id)}</span>
        )}
        {time && <span className="block">{time}</span>}
        {traced && <Tag strong>In trace</Tag>}
      </span>
    </>
  );
  return (
    <article
      data-ui
      aria-label={r.labelOf(id)}
      data-kind={r.natureOf(action).kind ?? undefined}
      data-traced={traced || undefined}
      className={
        "relative overflow-hidden rounded-lg " +
        (traced
          ? "outline-3 outline-accent " +
            // Between the cells of a table there is no room for a line around one.
            (inTable ? "-outline-offset-3" : "outline-offset-2")
          : "")
      }
      onClick={(event) => {
        const pressed = event.target as HTMLElement;
        if (pressed.closest("button, a, summary, select, input, label")) return;
        const { selection } = r;
        const within =
          selection?.kind === "ingredient"
            ? traced
            : selection?.actionId === id ||
              action.outputs.some((output) => output.id === selection?.id);
        if (selection && !within) onSelect?.(null);
      }}
    >
      {needs.length > 0 && (
        <ul
          className={
            (inTable ? "" : "bg-soft ") +
            // Needs that are only told take no room.
            (needs.some(({ how }) => how === "apart") ? "py-1.5" : "")
          }
        >
          {needs.map(({ item }) => item)}
        </ul>
      )}
      {scope?.points.has(id) ? (
        <div className={bar}>{name}</div>
      ) : (
        <details>
          <summary className={bar + " hover:bg-hover -outline-offset-4"}>
            {name}
            <span className="sr-only">
              {" "}
              Full step{scope && " of " + r.labelOf(id)}
            </span>
          </summary>
          <FullStep {...{ r, props, action }} />
        </details>
      )}
      {references.length > 0 && (
        <div className="flex flex-wrap gap-2 bg-soft px-3 py-2">
          {references}
        </div>
      )}
    </article>
  );
}

/** The ingredient of a row in the table, and of a line in the list under the branches. */
export function RowHeader({
  r,
  props,
  row,
}: Drawn & { row: Layout["rows"][number] }) {
  const { document: doc, tools = true } = props;
  const ownerOf = (id: string) =>
    r.ownerOf(id) && <span className="block text-sm">{r.ownerOf(id)}</span>;
  const about = (line: Line) => (
    <>
      {ownerOf(line.id!)}
      <Stock {...{ props, line }} />
      <Changes {...{ props, line }} />
    </>
  );
  const trace = (line: Line, press: (id: string) => void) =>
    tools && (
      <Chip
        data-ingredient-control={line.id}
        chosen={
          r.selection?.kind === "ingredient" && r.selection.id === line.id
        }
        aria-label={`Trace ${line.text} (${r.lineTag(line.id!)})`}
        onClick={() => press(line.id!)}
      >
        Trace
      </Chip>
    );
  /** Which steps take the line, and how much. Without tools the steps say it themselves. */
  const shares = (line: Line) => {
    const all = r.graph!.actions.flatMap((action) =>
      action.inputs.flatMap((input, position) => {
        if (input.source !== "ingredient" || input.source_id !== line.id)
          return [];
        const link = tools && r.linkForUse(action.id, position);
        // The words of the line have the amount already, if the step takes all of it.
        const amount =
          props.lineAt && !r.shareOf(action, input, position)
            ? null
            : r.amount(action, input, position);
        return [
          <li key={action.id + ":" + position}>
            {amount && amount + " · "}
            {action.label}
            {link && (
              <div className="py-1">
                <Reference
                  {...{ r, link }}
                  use={{ actionId: action.id, position }}
                  from="source"
                />
              </div>
            )}
          </li>,
        ];
      }),
    );
    return (
      all.length > (tools ? 0 : 1) &&
      (tools || !props.lineAt) && <ul className="text-sm">{all}</ul>
    );
  };

  if (row.groupId) {
    const members = r.ingredients.filter((line) => line.group === row.groupId);
    const title = doc.ingredient_groups?.find(
      (group) => group.id === row.groupId,
    )?.title;
    return (
      <>
        <strong className="font-bold">
          {title ?? "Group"} ({members.length} ingredients)
        </strong>
        <span className="block text-sm">Collapsed · actions stay visible</span>
        <ul className="grid gap-2 pt-1">
          {members.map((line) => (
            <li key={line.id}>
              <div className={BESIDE}>
                <LineWords {...{ r, props, line }} />
                {trace(line, r.traceFromAction)}
              </div>
              {about(line)}
              {shares(line)}
            </li>
          ))}
        </ul>
      </>
    );
  }
  const line = r.ingredients.find((each) => each.id === row.ingredientId);
  if (!line) {
    const { words, first } = r.emptyRow(row);
    return (
      <>
        <strong className="font-normal text-quiet">{words}</strong>
        {first && ownerOf(first)}
      </>
    );
  }
  return (
    <>
      <div className={BESIDE}>
        <strong>
          <LineWords {...{ r, props, line }} />
        </strong>
        {trace(line, r.selectIngredient)}
      </div>
      {about(line)}
      {shares(line)}
      {tools && props.quantityControl && (
        <div data-old>
          {props.quantityControl(line, doc.ingredients.indexOf(line))}
        </div>
      )}
    </>
  );
}

/** What no step takes, and the steps that the diagram does not draw. */
export function NotDrawn({ r, props }: Drawn) {
  const { scope, stepText } = props;
  const used = new Set(
    r.graph!.actions.flatMap((action) =>
      action.inputs.map((input) => input.source_id),
    ),
  );
  const unused = r.ingredients.filter((line) => !used.has(line.id!));
  return (
    <>
      {unused.length > 0 && (
        <section aria-label="Not used in a step">
          <h3 className="pb-1 text-lg font-bold">Not used in a step</h3>
          <ul className="grid gap-1">
            {unused.map((line) => (
              <li key={line.id}>
                <LineWords {...{ r, props, line }} />
                {r.ownerOf(line.id!) && (
                  <span className="block text-sm">{r.ownerOf(line.id!)}</span>
                )}
                {props.tools === false && <Stock {...{ props, line }} />}
                <Changes {...{ props, line }} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {r.loose.length > 0 && (
        <section aria-label="Other steps">
          <h3 className="pb-1 text-lg font-bold">Other steps</h3>
          {r.loose.some((step) => scope?.stepNotes?.has(step.id!)) && (
            <p className="pb-1 text-sm">{AS_WRITTEN}</p>
          )}
          <ul className="grid gap-1">
            {r.loose.map((step) => (
              <li key={step.id}>
                {stepText ? stepText(step) : step.text}
                {r.ownerOf(step.id!) && (
                  <span className="block text-sm">{r.ownerOf(step.id!)}</span>
                )}
                {scope?.stepNotes?.get(step.id!)?.map((text, i) => (
                  <Note key={i}>{text}</Note>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
