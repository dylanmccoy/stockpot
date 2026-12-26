import type { Line } from "./api";

/** What is not certain about the reading of a line. */
export function doubtsOf({ interpretation, unresolved, text }: Line) {
  const changed =
    interpretation?.source_text && interpretation.source_text !== text;
  return [
    (interpretation?.needs_review || changed) && "interpretation needs review",
    !!interpretation?.unresolved.length && "partial interpretation",
    unresolved && "unresolved — excluded from calculations",
  ].filter((doubt): doubt is string => !!doubt);
}

/** The labels that follow an ingredient line. */
export const LineTags = ({ line }: { line: Line }) => (
  <>
    {line.optional && <span className="optional-tag"> (optional)</span>}
    {doubtsOf(line).map((doubt) => (
      <span key={doubt} className="unresolved-tag">
        {" "}
        ({doubt})
      </span>
    ))}
  </>
);

/** Goes with the steps of a recipe that a plan changes. */
export const AS_WRITTEN =
  "Steps are as the author wrote them. Their amounts leave out your plan's changes, even where no note says so.";
