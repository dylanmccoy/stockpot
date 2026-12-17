import { describe, expect, it } from "vitest";
import {
  editMentions,
  editMentionsAtSelection,
  insertMention,
  renameMentions,
} from "./stepMentions";

describe("linked text spans", () => {
  it("does not transfer identity to identical literal text after deletion", () => {
    const mentions = [
      { source: "ingredient" as const, uid: "first", start: 0, end: 5 },
    ];
    expect(
      editMentionsAtSelection(
        "flour flour",
        "flour",
        mentions,
        { start: 0, end: 6 },
        0,
      ),
    ).toEqual([]);
    expect(
      editMentionsAtSelection(
        "flour flour",
        "flour",
        mentions,
        { start: 5, end: 11 },
        5,
      ),
    ).toEqual(mentions);
  });

  it("replaces the complete selected mention query at the caret", () => {
    const next = insertMention(
      "@flour",
      [],
      0,
      6,
      "ingredient",
      "first",
      "flour",
    );
    expect(next.text).toBe("flour");
  });
  it("keeps identities through edits and renames, including repeated names", () => {
    const mentions = [
      { source: "ingredient" as const, uid: "first", start: 4, end: 9 },
      { source: "ingredient" as const, uid: "second", start: 14, end: 19 },
    ];
    expect(
      editMentions(
        "Mix flour and flour.",
        "Now Mix flour and flour.",
        mentions,
      ),
    ).toEqual(
      mentions.map((m) => ({ ...m, start: m.start + 4, end: m.end + 4 })),
    );
    expect(
      renameMentions(
        "Mix flour and flour.",
        mentions,
        "ingredient",
        "second",
        "rye",
      ),
    ).toEqual({
      text: "Mix flour and rye.",
      mentions: [mentions[0], { ...mentions[1], end: 17 }],
    });
    expect(
      editMentions("Mix flour and flour.", "Mix flour and oats.", mentions),
    ).toEqual([mentions[0]]);
  });

  it("inserts a reference without duplicating existing spans", () => {
    const next = insertMention(
      "Mix @fl and water",
      [{ source: "ingredient", uid: "water", start: 12, end: 17 }],
      4,
      7,
      "ingredient",
      "flour",
      "flour",
    );
    expect(next.text).toBe("Mix flour and water");
    expect(next.mentions.map((m) => [m.uid, m.start, m.end])).toEqual([
      ["flour", 4, 9],
      ["water", 14, 19],
    ]);
  });
});
