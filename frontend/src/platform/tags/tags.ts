import { useCallback, useEffect, useRef, useState } from "react";
import type { Reply } from "../api";
import { listed } from "../recipe/shoppingWords";
import { errorText, usePanelRequest } from "../usePanelRequest";

/**
 * A word of the household on its recipes, such as “Weeknight”. `parts/Tag.tsx` is another thing: the
 * look of a small label.
 */
export type RecipeTag = Reply<"RecipeTag">;
/** A tag with what changing it everywhere needs. */
export type HouseholdTag = Reply<"HouseholdTag">;

const quoted = (name: string) => `“${name}”`;
/** “the tag “Weeknight”” or “the tags “Quick” and “Weeknight””. */
export const inWords = (tags: RecipeTag[]) =>
  `the tag${tags.length > 1 ? "s" : ""} ${listed(tags.map(({ name }) => quoted(name)))}`;

/**
 * Whether two names are the same tag, as `normalize` of the server tells. Accents count. Capitals,
 * spaces, curly apostrophes and signs that nobody sees do not.
 */
export const sameName = (one: string, other: string) =>
  plain(one) === plain(other);
const plain = (name: string) =>
  name
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(
      /\p{Cc}|(?![\u200D\u{E0020}-\u{E007F}])\p{Cf}|\p{Variation_Selector}|[\u115F\u1160\u3164\uFFA0]/gu,
      "",
    )
    .replace(/[‘’ʼ]/g, "'")
    .replace(/ +/g, " ")
    .trim()
    // “ß” is “SS” in capitals.
    .toUpperCase()
    .toLowerCase()
    .normalize("NFC");

/** Every tag of the household. They are read each time that a sheet with them opens. */
export function useHouseholdTags(open: boolean) {
  const { read } = usePanelRequest();
  const [tags, setTags] = useState<HouseholdTag[] | null>(null);
  const [problem, setProblem] = useState("");
  const turn = useRef(0);
  const show = useCallback((next: HouseholdTag[]) => {
    turn.current++;
    setProblem("");
    setTags(next);
  }, []);
  /** Resolves to what it found, or to null. */
  const look = useCallback(async () => {
    const mine = ++turn.current;
    setProblem("");
    try {
      const reply = await read<Reply<"HouseholdTags">>("/tags");
      if (!reply || mine !== turn.current) return null;
      setTags(reply.tags);
      return reply.tags;
    } catch (e) {
      if (mine === turn.current) setProblem(errorText(e));
      return null;
    }
  }, [read]);
  useEffect(() => {
    if (open) void look();
  }, [open, look]);
  return { tags, problem, look, show };
}
