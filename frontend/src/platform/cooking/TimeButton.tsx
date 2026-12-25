import { Button } from "../parts/Button";
import type { StepTime } from "../recipe/stepWords";

/** The server takes no longer timer. */
const WEEK = 7 * 24 * 60 * 60;

/** A time that a step writes. One press starts a timer for the least of it. */
export function TimeButton({
  time,
  words,
  onStart,
}: {
  time: StepTime;
  words: string;
  onStart: (seconds: number) => void;
}) {
  const seconds = time.min_seconds;
  if (seconds < 1 || seconds > WEEK) return words;
  return (
    <Button
      look="inline"
      aria-label={"Start a timer of " + words}
      onClick={() => onStart(seconds)}
    >
      {words}
    </Button>
  );
}
