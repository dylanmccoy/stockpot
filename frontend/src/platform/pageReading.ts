/** What the local model read on a page, and the text a person's decisions make of it. `page_reading.py` is the authority. */
import type { Region } from "./StoredPicture";

export type Span = {
  id: string;
  line: number;
  region: Region;
  kind: "text" | "amount" | "time" | "allocation";
  reading: string | null;
  uncertain: boolean;
  needs_decision: boolean;
};
export type Action = "keep" | "correct" | "unreadable" | "leave_out";
/** `text` is what was typed. Only a correction uses it. */
export type Decision = { action: Action; text?: string | null };
export type Decisions = Record<string, Decision>;

export const UNREADABLE = "[unreadable]";

/** Whether this part can be written as it stands. */
export function settled(span: Span, decision: Decision | undefined) {
  if (!decision) return !span.needs_decision;
  return decision.action !== "correct" || !!decision.text?.trim();
}

/** Joins the parts of a line as `_join` in `page_reading.py` does: a mark joins a word, never a number. */
const join = (parts: string[]) =>
  parts.reduce((line, part) =>
    /^[,.;:!?)]+(?: |$)/.test(part) && !/\p{N}$/u.test(line)
      ? line + part
      : line + " " + part,
  );

/** The text these decisions write. A part that is still open shows its number. */
export function assemble(spans: Span[], decisions: Decisions) {
  const lines = new Map<number, string[]>();
  spans.forEach((span, i) => {
    const decision = decisions[span.id];
    const written = !settled(span, decision)
      ? `[part ${i + 1}?]`
      : {
          keep: span.reading,
          correct: decision?.text?.trim(),
          unreadable: UNREADABLE,
          leave_out: null,
        }[decision?.action ?? "keep"];
    if (written)
      lines.set(span.line, [...(lines.get(span.line) ?? []), written]);
  });
  return [...lines.values()].map(join).join("\n");
}

/** The decisions as the server takes them. */
export const decided = (spans: Span[], decisions: Decisions) =>
  spans.flatMap(({ id }) => {
    const decision = decisions[id];
    if (!decision) return [];
    const { action, text } = decision;
    return [{ span_id: id, action, ...(action === "correct" && { text }) }];
  });
