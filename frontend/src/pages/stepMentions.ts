import type { MentionDraft } from "./RecipeActionEditor";

/** Move unaffected spans across a text edit and drop spans whose text changed. */
export function editMentions(
  before: string,
  after: string,
  mentions: MentionDraft[],
): MentionDraft[] {
  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    before[start] === after[start]
  )
    start++;
  let suffix = 0;
  while (
    suffix < before.length - start &&
    suffix < after.length - start &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  )
    suffix++;
  const oldEnd = before.length - suffix;
  const delta = after.length - before.length;
  return mentions.flatMap((m) => {
    if (m.end <= start) return [m];
    if (m.start >= oldEnd)
      return [{ ...m, start: m.start + delta, end: m.end + delta }];
    return [];
  });
}

/** Apply a known input selection, including repeated literal text. */
export function editMentionsAtSelection(
  before: string,
  after: string,
  mentions: MentionDraft[],
  selection: { start: number; end: number },
  caret: number,
): MentionDraft[] {
  let { start, end } = selection;
  const delta = after.length - before.length;
  if (start === end && delta < 0) {
    if (caret < start) start += delta;
    else end -= delta;
  }
  const inserted = after.length - (before.length - (end - start));
  if (
    start < 0 ||
    inserted < 0 ||
    before.slice(0, start) !== after.slice(0, start) ||
    before.slice(end) !== after.slice(start + inserted)
  ) {
    return editMentions(before, after, mentions);
  }
  return mentions.flatMap((m) => {
    if (m.end <= start) return [m];
    if (m.start >= end)
      return [{ ...m, start: m.start + delta, end: m.end + delta }];
    return [];
  });
}

/** Rewrite linked labels while preserving surrounding prose and other spans. */
export function renameMentions(
  text: string,
  mentions: MentionDraft[],
  source: MentionDraft["source"],
  uid: string,
  name: string,
) {
  let result = "";
  let cursor = 0;
  const updated: MentionDraft[] = [];
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    result += text.slice(cursor, m.start);
    const start = result.length;
    result +=
      m.source === source && m.uid === uid ? name : text.slice(m.start, m.end);
    updated.push({ ...m, start, end: result.length });
    cursor = m.end;
  }
  return { text: result + text.slice(cursor), mentions: updated };
}

export function insertMention(
  text: string,
  mentions: MentionDraft[],
  start: number,
  end: number,
  source: MentionDraft["source"],
  uid: string,
  name: string,
) {
  const next = text.slice(0, start) + name + text.slice(end);
  const shifted = editMentionsAtSelection(
    text,
    next,
    mentions,
    { start, end },
    start + name.length,
  );
  return {
    text: next,
    mentions: [
      ...shifted,
      { source, uid, start, end: start + name.length },
    ].sort((a, b) => a.start - b.start),
  };
}
