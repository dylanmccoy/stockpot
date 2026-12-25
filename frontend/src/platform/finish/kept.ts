import type { Reply } from "../api";
import { writePrivateDraft } from "../draftStorage";
import { tabToken } from "../signIn";
import type { Answers, Done } from "./answers";

// What this tab keeps of a cook until it is saved, each by the ID of the cook.

/** The answers. Null until something is answered. */
export const answersAt = (cookId: string) => "finish/" + cookId;
/** Each Done without an answer, oldest first, with the whole request. */
export const sentAt = (cookId: string) => "finish-sent/" + cookId;
export type Sent = {
  body: Done & { operation_id: string; version: number };
  /** The dishes and batches it is for. */
  scopes: string[];
  /** The foods that could be marked as gone. */
  foods: string[];
  /** What it says of these. */
  answers: Answers;
};
/** What an Undo left as it was, because someone had changed it since. */
export const stayedAt = (cookId: string) => "finish-stayed/" + cookId;
export type Stayed = Array<Reply<"KeptAfterUndo">>;

/** For the page of the copy, which is not open yet. */
export const keepStayed = (cookId: string, stayed: Stayed) =>
  writePrivateDraft(stayedAt(cookId), "", tabToken(), stayed);
