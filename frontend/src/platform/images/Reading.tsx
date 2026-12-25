import { Button } from "../parts/Button";
import type { ImageSource } from "./image";
import { readingState, unusedReading } from "./readingState";

export const SENDS =
  "This sends the whole image to the local AI on the computer that runs Stockpot, which may keep a copy. Nothing you typed is sent.";

/** The way to a reading that nobody has used yet. */
export const FinishedReading = ({ onLook }: { onLook: () => void }) => (
  <p className="flex flex-wrap items-center gap-x-2 rounded-xl bg-notice px-3 py-1">
    The local AI has read this image.
    <Button look="link" onClick={onLook}>
      Look at it
    </Button>
  </p>
);

/** How the reading by the local AI goes, below the box for the text. */
export function ReadingProgress({
  source,
  behind,
  busy,
  onStop,
  onLook,
}: {
  source: ImageSource;
  /** A request was made, and how it is doing could not be loaded yet. */
  behind: boolean;
  busy: boolean;
  onStop: (job: string) => void;
  onLook: () => void;
}) {
  const state = readingState(source);
  return (
    <div className="grid justify-items-start gap-1">
      <div role="status">
        {behind ? (
          <p>The local AI was asked. How it goes could not be loaded yet.</p>
        ) : unusedReading(source) ? (
          <FinishedReading onLook={onLook} />
        ) : (
          state && (
            <p>
              {state.words}
              {state.goesOn &&
                " If you use your text now, the reading will not be used."}
            </p>
          )
        )}
      </div>
      {!behind && state?.stop && (
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={() => onStop(source.recognition!.job_id)}
        >
          Stop reading
        </Button>
      )}
    </div>
  );
}
