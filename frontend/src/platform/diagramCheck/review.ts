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
