import type { Line } from "./api";

/** The labels that follow an ingredient line. */
export function LineTags({ line }: { line: Line }) {
  const changed =
    line.interpretation?.source_text &&
    line.interpretation.source_text !== line.text;
  return (
    <>
      {line.optional && <span className="optional-tag"> (optional)</span>}
      {(line.interpretation?.needs_review || changed) && (
        <span className="unresolved-tag"> (interpretation needs review)</span>
      )}
      {!!line.interpretation?.unresolved.length && (
        <span className="unresolved-tag"> (partial interpretation)</span>
      )}
      {line.unresolved && (
        <span className="unresolved-tag">
          {" "}
          (unresolved — excluded from calculations)
        </span>
      )}
    </>
  );
}

/** Goes with the steps of a recipe that a plan changes. */
export const AS_WRITTEN =
  "Steps are as the author wrote them. Their amounts leave out your plan's changes, even where no note says so.";
