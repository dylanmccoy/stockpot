import type { ActionBar, Branches } from "./branches";

const percent = (part: number) => part * 100 + "%";
/** Letters that fit in a bar as wide as the whole panel on a desktop. A shorter bar has no words. */
const LETTERS = 130;

const LOOK = {
  done: "bg-on-bar/30",
  now: "bg-bar-accent text-bar",
  later: "bg-on-bar/15",
};
const STATE = { done: "done", now: "now", later: "later" };

const words = ({ label, minutes, state }: ActionBar) =>
  [label, minutes !== null && `${Math.ceil(minutes)} min`, STATE[state]]
    .filter(Boolean)
    .join(", ");

/**
 * The branches of the diagram, each in its own row, as long as they take. What is joined stands over
 * the rows it joins. A screen reader gets them as a list.
 */
export function BranchBars({ branches }: { branches: Branches }) {
  const { rows, bars, waits } = branches;
  const row = 100 / rows;
  const place = (first: number, last: number, start: number, end: number) => ({
    top: first * row + "%",
    height: (last - first + 1) * row + "%",
    left: percent(start),
    width: percent(end - start),
  });
  return (
    <>
      <ul className="sr-only">
        {bars.map((bar) => (
          <li key={bar.id}>{words(bar)}</li>
        ))}
      </ul>
      <div
        aria-hidden
        className="[--bar-row:1.125rem] md:[--bar-row:2rem]"
        style={{ height: `calc(${rows} * var(--bar-row))` }}
      >
        <div className="relative h-full">
          {waits.map((wait, i) => (
            <div
              key={i}
              className="absolute flex items-center px-1"
              style={place(wait.row, wait.row, wait.start, wait.end)}
            >
              <div className="w-full border-t-2 border-dashed border-on-bar/40" />
            </div>
          ))}
          {bars.map((bar) => (
            <div
              key={bar.id}
              className="absolute p-0.5"
              style={place(bar.rows[0], bar.rows[1], bar.start, bar.end)}
            >
              <div
                className={
                  "flex h-full items-center justify-center overflow-hidden rounded-sm text-xs font-semibold whitespace-nowrap " +
                  LOOK[bar.state]
                }
              >
                {(bar.end - bar.start) * LETTERS > bar.label.length + 4 && (
                  <span className="max-md:hidden">
                    {bar.state === "done" && "✓ "}
                    {bar.label}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
