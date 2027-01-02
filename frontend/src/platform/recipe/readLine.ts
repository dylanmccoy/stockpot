import type { Line } from "../api";
import type { LineChoice } from "./line/useLineFood";

/** The words of a line are no longer the ones that the server read, or it doubts them. */
export const readBefore = ({ interpretation: read, text }: Line) =>
  !!read?.needs_review || (!!read?.source_text && read.source_text !== text);

/** Whether the server read a line and it has not changed since. */
export const wellRead = (line: Line) =>
  !line.unresolved &&
  !!line.interpretation?.requirements.length &&
  !readBefore(line);

/** “a”, “b”. */
export const quoted = (parts: string[]) =>
  parts.map((words) => `“${words}”`).join(", ");

/**
 * What the server made of a line, in plain words. Nothing when it read all of it. A line without a
 * saved reading was read only now, for `choices`, or not at all.
 */
export function howRead(
  line: Line,
  choices: Array<Pick<LineChoice, "choice">> | undefined,
  /** Nothing can be changed here. */
  fixed: boolean,
) {
  const { interpretation: read, unresolved } = line;
  if (readBefore(line))
    return "This line changed after it was read, so its amounts may be wrong. Check it in the editor.";
  const known = !!read?.requirements.length;
  if (!known && !choices) return "";
  // Such as a line that someone left open when they checked an import.
  if (unresolved && (known || choices?.length))
    return (
      "Nobody was sure about this line, so it is not counted anywhere." +
      (fixed
        ? ""
        : " If it is right, choose its food here or say so in the editor.")
    );
  if (!known)
    return choices?.length
      ? "This line has no food yet, so Stockpot cannot tell whether you have it."
      : "Nobody could read an amount and a food in this line, so it is not counted anywhere.";
  if (read.unresolved.length)
    return `A part of this line is not counted: ${quoted(read.unresolved)}.`;
  return "";
}
