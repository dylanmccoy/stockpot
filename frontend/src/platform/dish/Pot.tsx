/**
 * A pot. Its lid moves while something is on its way, or pops once when something is done. It is
 * only for the eye: the words beside it say the same, and a press goes through it. It keeps still on
 * a device that asks for that.
 */
export function Pot({
  does,
  onRest,
  className,
}: {
  does?: "simmer" | "pop";
  /** Runs once the lid has popped. */
  onRest?: () => void;
  /** Its place and its width. */
  className: string;
}) {
  const moves = {
    simmer: "motion-safe:animate-simmer",
    pop: "motion-safe:animate-pop",
  };
  return (
    <svg
      viewBox="0 0 64 60"
      aria-hidden="true"
      data-pot={does ?? "still"}
      className={"pointer-events-none flex-none " + className}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2.5"
    >
      <g className="fill-dish-steel stroke-dish-pan">
        <path d="M12 34H5M52 34h7" fill="none" strokeWidth="5" />
        <path d="M11 27h42v19q0 9-9 9H20q-9 0-9-9z" />
      </g>
      <path d="M18 34v11q0 4 4 5" fill="none" className="stroke-dish-plate" />
      <g
        onAnimationEnd={onRest}
        className={
          "origin-center fill-dish-red stroke-dish-pan [transform-box:fill-box] " +
          (does ? moves[does] : "")
        }
      >
        <path d="M9 27q2-9 23-9t23 9z" />
        <circle cx="32" cy="15.5" r="3" />
      </g>
    </svg>
  );
}
