import { Tick } from "../parts/Checkbox";
import { FACES, type Face } from "./words";

const PLATES: Record<Face, React.ReactNode> = {
  5: (
    <path
      d="M31 41l7 7 13-15"
      fill="none"
      className="stroke-dish-leaf-dark"
      strokeWidth="5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  3: <path d="M22 48a19 19 0 0 0 36 0z" className="fill-dish-food-orange" />,
  1: (
    <>
      <circle cx="40" cy="40" r="21" className="fill-dish-food-orange" />
      <path
        d="M30 36q5-6 10 0t10 0M30 46q5-6 10 0t10 0"
        className="stroke-dish-swirl"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
      />
    </>
  ),
};

/** How one dish was. Pressing the chosen face takes it back. */
export function Faces({
  name,
  face,
  onFace,
}: {
  name: string;
  face?: Face;
  onFace: (face: Face | undefined) => void;
}) {
  return (
    <div
      role="group"
      aria-label={"How was " + name}
      className="grid grid-cols-3 gap-2 md:gap-3.5"
    >
      {([5, 3, 1] as const).map((each) => (
        <button
          key={each}
          type="button"
          aria-pressed={face === each}
          onClick={() => onFace(face === each ? undefined : each)}
          className={
            "relative grid content-start justify-items-center gap-2 rounded-xl border-3 px-1 py-3 text-center text-sm font-bold disabled:cursor-not-allowed md:px-2 md:py-4 md:text-lg motion-safe:transition motion-safe:active:scale-95 " +
            (face === each
              ? "border-accent bg-notice"
              : "border-transparent bg-soft enabled:hover:bg-notice")
          }
        >
          {face === each && (
            <span className="absolute top-2 right-2 rounded-round bg-accent p-1 text-on-accent">
              <Tick className="size-4" />
            </span>
          )}
          <svg viewBox="0 0 80 80" aria-hidden="true" className="w-17 md:w-22">
            <circle
              cx="40"
              cy="40"
              r="36"
              className="fill-dish-plate stroke-accent"
              strokeWidth="3"
            />
            <circle
              cx="40"
              cy="40"
              r="25"
              fill="none"
              className="stroke-dish-rim-rose"
              strokeWidth="2.5"
            />
            {PLATES[each]}
          </svg>
          <span>
            {FACES[each]}
            <span className="sr-only"> for {name}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
