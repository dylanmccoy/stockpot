import type { CSSProperties, ReactNode } from "react";
import { DiagramStep, NotDrawn, RowHeader } from "./DiagramStep";
import {
  useEngineeringRenderer,
  type EngineeringReadingProps,
} from "./EngineeringTable";
import {
  laneNames,
  lanesOf,
  placesOf,
  type Join,
  type Place,
  type Side,
} from "./lanes";

/**
 * The branches of a diagram, running downward: at most two beside each other, joined where they
 * meet. The steps stand in the page in the order to read them, and a grid puts each in its branch.
 * Where two do not fit, such as with large text, they follow each other in one column.
 */
export function VerticalStages(props: EngineeringReadingProps) {
  const { document, rowOrder, scope, tools = true } = props;
  const r = useEngineeringRenderer(props);
  if (!r.graph?.complete || !r.layout) return null;
  const lanes = lanesOf(document, rowOrder, scope?.before);
  const { places, joins, deepest } = placesOf(lanes);
  const names = laneNames(
    document,
    lanes,
    ({ id }) => r.numberOf(id),
    scope?.owners,
  );
  const area = ({
    row,
    rows,
    side,
    depth,
  }: Pick<Place, "row" | "rows" | "depth"> & { side: Side }) => {
    // One column for each line that can run down at the side, then the two for the branches.
    const middle = deepest + 2;
    const [from, to] = [
      side === "right" ? middle : depth + 1,
      side === "left" ? middle : middle + 1,
    ];
    return {
      "--area": `${row} / ${from} / ${row + rows} / ${to}`,
    } as CSSProperties;
  };
  return (
    <section
      data-ui
      aria-label="Steps from top to bottom"
      className="@container grid w-full max-w-text gap-5"
    >
      {tools && props.scaled && !scope && (
        <p className="text-sm">
          Amounts for {props.size ?? "scale " + (props.scale ?? "1")}.
        </p>
      )}
      <ol
        className="grid @min-[17rem]:[grid-template-columns:var(--columns)]"
        style={
          {
            "--columns":
              `repeat(${deepest}, 1rem) repeat(2, minmax(0, 1fr))`.replace(
                "repeat(0, 1rem) ",
                "",
              ),
          } as CSSProperties
        }
      >
        {lanes.order.map((id, i) => {
          const lane = lanes.laneOf.get(id)!;
          const place = places.get(id)!;
          const name = names.get(lane);
          const first = lane.steps[0] === id;
          const last = lane.steps[lane.steps.length - 1] === id;
          const before = lanes.order[i - 1];
          return (
            <li
              key={id}
              style={area(place)}
              className={
                "relative flex flex-col @min-[17rem]:[grid-area:var(--area)] " +
                (place.side === "left"
                  ? "@min-[17rem]:pr-1.25 "
                  : place.side === "right"
                    ? "@min-[17rem]:pl-1.25 "
                    : "") +
                (place.apart ? "@min-[17rem]:pt-5" : "")
              }
            >
              {name &&
                (first ? (
                  <p className="pb-2 text-lg leading-snug font-bold">{name}</p>
                ) : (
                  lanes.laneOf.get(before) !== lane && (
                    <p className="pb-2 font-bold @min-[17rem]:sr-only">
                      {name}, continued
                    </p>
                  )
                ))}
              <DiagramStep
                {...{ r, props, id }}
                told={(need) =>
                  lanes.next(need) !== id
                    ? "apart"
                    : need === before
                      ? "above"
                      : "joined"
                }
              />
              <Below
                aside={last && lanes.waits(lane)}
                goesOn={!!lanes.next(id)}
                next={lanes.next(id) === lanes.order[i + 1]}
              />
            </li>
          );
        })}
        {joins.map((join, i) => (
          <Line key={i} join={join} area={area} />
        ))}
      </ol>
      {tools && (
        <section aria-label="Ingredients" className="grid gap-3">
          <h3 className="text-lg font-bold">Ingredients</h3>
          {r.layout.rows
            .filter((row) => row.ingredientId !== null)
            .map((row) => (
              <div key={row.groupId ?? row.ingredientId}>
                <RowHeader {...{ r, props, row }} />
              </div>
            ))}
        </section>
      )}
      <NotDrawn {...{ r, props }} />
    </section>
  );
}

/** What stands between a step and the next: a line, or a gap where another branch goes on. */
function Below({
  aside,
  goesOn,
  next,
}: {
  /** The result waits while other steps go on. */
  aside: boolean;
  /** A line leads from here to a later step. */
  goesOn: boolean;
  /** That step comes right after this one, so the line shows in one column too. */
  next: boolean;
}) {
  const line = (className: string): ReactNode => (
    <span
      aria-hidden="true"
      className={"min-h-4.5 flex-1 self-center " + className}
    />
  );
  if (aside)
    return (
      <>
        {line("hidden border-l-4 border-dashed border-wire @min-[17rem]:block")}
        <p className="py-1 text-center text-sm text-quiet">Set aside</p>
        {line("hidden border-l-4 border-dashed border-wire @min-[17rem]:block")}
      </>
    );
  if (!goesOn) return <span aria-hidden="true" className="h-4.5" />;
  return line("w-1 " + (next ? "bg-wire" : "@min-[17rem]:bg-wire"));
}

/**
 * A line between branches. A turn stands in the two columns of its branches, each half from the
 * middle of its own, so that its ends meet the lines above and below however wide they are.
 */
function Line({
  join,
  area,
}: {
  join: Join;
  area: (place: Join) => CSSProperties;
}) {
  const at = "hidden @min-[17rem]:block @min-[17rem]:[grid-area:var(--area)] ";
  const down = "absolute top-0 left-1/2 -ml-0.5 h-full w-1 bg-wire";
  if (join.kind === "side")
    return (
      <li aria-hidden="true" style={area(join)} className={at + "pb-4.5"}>
        <span className="block h-full w-1 bg-wire" />
      </li>
    );
  if (join.kind === "across")
    return (
      <li
        aria-hidden="true"
        style={area(join)}
        className={at + "relative h-5.5"}
      >
        <span className="absolute inset-x-0 top-0 h-1 bg-wire" />
        {join.ends && <span className={down} />}
      </li>
    );
  return (["left", "right"] as const).map((side) => (
    <li
      key={side}
      aria-hidden="true"
      style={area({ ...join, side })}
      className={at + "h-5.5 " + (side === "left" ? "pr-1.25" : "pl-1.25")}
    >
      <span className="relative block h-full">
        <span
          className={
            "absolute top-0 h-1 bg-wire " +
            (side === "left"
              ? "-right-1.25 left-1/2 -ml-0.5"
              : "right-1/2 -left-1.25 -mr-0.5")
          }
        />
        {join.side === side && <span className={down} />}
      </span>
    </li>
  ));
}
