import type { ImageSource, Recognition } from "./image";

/** What the local AI is doing with an image, and what can be done about it. */
type State = {
  words: string;
  /** It goes on by itself, so a text used now makes it useless. */
  goesOn?: boolean;
  stop?: boolean;
  again?: boolean;
};

/** The most that one request sends, as `MAX_SENT_BYTES` on the server. */
const MOST_BYTES = 10 * 1024 * 1024;

const RUNNING = ["queued", "sending", "submitted"];
const UNREACHED = ["queue_unreachable", "poll_failed"];
const ENDED: Partial<Record<Recognition["state"], string>> = {
  complete: "The local AI could not read this image. Type its text.",
  failed: "Reading the image failed. Type its text.",
  superseded: "The text was changed meanwhile, so the reading was not used.",
  cancelled: "The reading was stopped.",
};

/** The reading that nobody has used yet, if there is one. */
export const unusedReading = ({ recognition }: ImageSource) =>
  recognition?.reading && !recognition.reading.decisions ? recognition : null;

/** Null when there is nothing to say, such as before the first request or once a reading was used. */
export function readingState({
  recognition: job,
  local,
  byte_size,
}: ImageSource): State | null {
  if (!job)
    return byte_size > MOST_BYTES
      ? {
          words: "This image is too large for the local AI. Type its text.",
        }
      : null;
  if (job.cancelling) return { words: "Stopping." };
  if (RUNNING.includes(job.state))
    return {
      words: !local.worker.alive
        ? "The part of Stockpot that asks the local AI is not running, so this waits."
        : UNREACHED.includes(job.problem ?? "")
          ? "The local AI cannot be reached. Stockpot keeps trying."
          : job.state === "queued"
            ? "Waiting to be sent to the local AI."
            : "The local AI is reading the image.",
      goesOn: true,
      stop: true,
    };
  if (job.state === "uncertain")
    return {
      words:
        "It is not sure that the local AI got this. Asking again may run it twice.",
      again: true,
      stop: true,
    };
  if (job.state === "needs_attention")
    return {
      words: "The local AI cannot go on with this image. Type its text.",
      stop: true,
    };
  if (job.reading) return null;
  if (!job.retries_left && !local.can_recognize)
    return {
      words:
        "The local AI has tried this image as often as it may. Type its text.",
    };
  return { words: ENDED[job.state] ?? "", again: true };
}
