import type { Line } from "../api";

/** The words of a line are no longer the ones that the server read, or it doubts them. */
export const readBefore = ({ interpretation: read, text }: Line) =>
  !!read?.needs_review || (!!read?.source_text && read.source_text !== text);

/** Whether the server read a line and it has not changed since. */
export const wellRead = (line: Line) =>
  !line.unresolved &&
  !!line.interpretation?.requirements.length &&
  !readBefore(line);
