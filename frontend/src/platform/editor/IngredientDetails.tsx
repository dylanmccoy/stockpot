import type { Line } from "../api";
import type { Interpretation } from "../IngredientReview";
import { sameValue } from "../draftMerge";
import { withoutBlanks } from "../lineFood";
import type { ReadWords } from "../lineReading";
import { Button } from "../parts/Button";
import { Problem } from "../parts/Section";
import { Loading } from "../parts/States";
import { lostWords } from "./draft";
import { faultsOf } from "./faults";
import { ReadingFields } from "./ReadingFields";
import { useReading } from "./useReading";

/** What the app read in one line, with every field. A change is in the draft at once. */
export function IngredientDetails({
  line,
  text,
  saved,
  match,
  words,
  tried,
  onChange,
  onBack,
}: {
  line: Line;
  /** The words that a save reads for this line. */
  text: string;
  saved: Line | undefined;
  /** A save would look for its foods. */
  match: boolean;
  words: ReadWords;
  /** A save was refused, so what is wrong shows. */
  tried: boolean;
  /** `lost` names what was set by hand and went with the words of before. */
  onChange: (reading: Interpretation, lost?: string) => void;
  /** Puts the reading back as it was saved. */
  onBack: () => void;
}) {
  const { shown, waiting, error, again } = useReading(
    line,
    text,
    saved,
    match,
    words,
  );
  const own = line.interpretation ?? null;
  const before = saved?.interpretation ?? null;
  const touched = !sameValue(own, before);
  if (!text)
    return <p>Write the ingredient first. Then its details show here.</p>;
  if (!shown)
    return error ? (
      <NotRead error={error} again={again} />
    ) : (
      <Loading words="Reading this line…" />
    );
  const { reading, lost, unmatched } = shown;
  const old =
    !!reading.needs_review ||
    (!!reading.source_text && reading.source_text !== text);
  /** It becomes the cook's. Its words stay those it was read from. */
  const byHand = ({ automatic: _mark, ...next }: Interpretation) => ({
    ...next,
    needs_review: false,
    source_text: next.source_text ?? saved?.text ?? text,
  });
  const change = (next: Interpretation) =>
    onChange(next, lost.length ? lostWords(text, lost) : undefined);
  const right = () =>
    change({ ...byHand(withoutBlanks(reading)), source_text: text });
  const unchecked = unmatched || (old && !waiting && !error && !!own);
  return (
    <div className="grid gap-4">
      <div role="status" className="grid gap-1">
        {waiting && <p className="text-quiet">Reading the new words…</p>}
        {unchecked ? (
          <p className="font-semibold">
            This does not fit the words of the line, so the line counts for
            nothing until someone checks it. Correct it here, then press “This
            is right”.
          </p>
        ) : reading.automatic || !own ? (
          <p>The app read this by itself. Nobody has checked it.</p>
        ) : (
          <p>Someone checked this.</p>
        )}
        {lost.length > 0 && <p>{lostWords(text, lost)}</p>}
      </div>
      {error && <NotRead error={error} again={again} />}
      <ReadingFields
        reading={reading}
        faults={tried && own ? faultsOf(withoutBlanks(own)) : undefined}
        onChange={(next) => change(byHand(next))}
      />
      <div className="flex flex-wrap gap-2">
        {/* What shows was read from other words until the new ones are read. */}
        {!waiting &&
          !error &&
          (unchecked ||
            reading.automatic ||
            !own ||
            !!reading.needs_review) && (
            <Button onClick={right}>This is right</Button>
          )}
        {touched && (
          <Button onClick={onBack}>
            {before ? "Put back as saved" : "Take my changes away"}
          </Button>
        )}
      </div>
    </div>
  );
}

const NotRead = ({ error, again }: { error: string; again: () => void }) => (
  <div className="grid justify-items-start gap-2">
    <Problem>This line could not be read. {error}</Problem>
    <Button onClick={again}>Try again</Button>
  </div>
);
