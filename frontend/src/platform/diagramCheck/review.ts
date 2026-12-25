import type { Body, Document, Reply } from "../api";
import type { Conflict } from "../ConversionReview";

/** A diagram that waits for someone to accept it, or how that ended. */
export type Review = Omit<
  Reply<"ReadReview">,
  "document" | "source" | "conflicts"
> & { document: Document; source: Document; conflicts: Conflict[] };

export type ReviewList = Reply<"ReviewList">;
export type Listed = ReviewList["engineering_conversions"][number];

export const pathOf = (id: string) => "/engineering-conversions/" + id;

export type Reason = NonNullable<
  Body<"platform_app__conversion__Rejection">["reason"]
>;
/** Why someone rejects a diagram. Chef mode and the full review offer the same. */
export const WHY: Array<[Reason, string]> = [
  ["wrong_recipe", "It is for another recipe"],
  ["missing_content", "Something is missing"],
  ["wrong_content", "Something is wrong"],
  ["not_wanted", "I do not want it"],
  ["other", "Something else"],
];

/** How a draft ended. */
export const endedText = ({ state, stale }: Pick<Review, "state" | "stale">) =>
  state === "approved"
    ? "Someone accepted this diagram."
    : state === "rejected"
      ? "Someone rejected this diagram."
      : stale
        ? "The recipe changed, so this diagram no longer fits."
        : "This diagram was closed.";

export const NO_ANSWER = "No answer came. Press again to find out.";

/** The number of a step, as the recipe shows it. */
export const stepNumber = ({ steps }: Pick<Document, "steps">, id: string) =>
  steps.findIndex((line) => line.id === id) + 1;

/** The model's own answer against a correction, and not something that the recipe changed. */
export const isModels = ({ id }: Pick<Conflict, "id">) =>
  id.startsWith("generated:");
