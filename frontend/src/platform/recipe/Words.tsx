import type { ReactNode } from "react";
import type { StepPart, StepTime } from "./stepWords";

/** An amount in the accent color. One that is not scaled says so in words. */
function Amount({ text, unscaled }: { text: string; unscaled?: boolean }) {
  return unscaled ? (
    <>
      <b className="font-bold">{text}</b>{" "}
      <span className="text-sm whitespace-nowrap text-quiet">(not scaled)</span>
    </>
  ) : (
    <b className="font-bold text-accent">{text}</b>
  );
}

/**
 * The words of a line or a step with its amounts marked. `time` draws a written time, for example
 * as a button that starts a timer. Without it a time is plain text.
 */
export function Words({
  parts,
  time,
}: {
  parts: StepPart[];
  time?: (time: StepTime, words: string) => ReactNode;
}) {
  /** The full stop or comma that this part begins with, if a drawn time stands before it. */
  const ending = (i: number) =>
    (time &&
      parts[i - 1]?.kind === "time" &&
      /^[.,;:!?)]+/.exec(parts[i].text)?.[0]) ||
    "";
  return parts.map((part, i) =>
    part.kind === "amount" ? (
      <Amount key={i} text={part.text} />
    ) : part.kind === "unscaled" ? (
      <Amount key={i} text={part.text} unscaled />
    ) : part.kind === "time" && time ? (
      // The browser would break the line between a button and a full stop.
      <span key={i} className="whitespace-nowrap">
        {time(part.time, part.text)}
        {parts[i + 1] && ending(i + 1)}
      </span>
    ) : (
      part.text.slice(ending(i).length)
    ),
  );
}

/** What the cook's plan does with a line or a step, besides the size. */
export const PlanNote = ({ children }: { children: ReactNode }) => (
  <span className="text-sm font-semibold">Plan: {children}</span>
);

/** What stock says of a line. It says it in words, so the color is only an extra. */
export const Mark = ({ children }: { children: ReactNode }) => (
  <span className="w-fit flex-none rounded-round bg-notice px-3 py-1 text-xs leading-snug font-semibold">
    {children}
  </span>
);
