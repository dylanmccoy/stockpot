/** Beside this many other characters a link is still what was meant. More are a recipe's text. */
const OTHER_WORDS = 200;
/** This many lines without a link are a recipe, not something to search for. */
const LINES = 3;
const AT_ONCE = 10;

const LINK = /(?<![\w@.])(?:https?:\/\/|www\.)[^\s<>"“”«»]+/gi;
const CLOSING: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

const count = (text: string, sign: string) => text.split(sign).length - 1;

/** Without the punctuation of the sentence around it. A bracket that it opened itself stays. */
function trimmed(link: string) {
  let end = link;
  for (;;) {
    const last = end.slice(-1);
    const opening = CLOSING[last];
    const loose = opening && count(end, last) > count(end, opening);
    if (!loose && !/[.,;:!?'’*_]/.test(last)) return end;
    end = end.slice(0, -1);
  }
}

/** The links in a text as it has them. One without anything behind its start is none. */
const linksIn = (text: string) =>
  (text.match(LINK) ?? [])
    .map(trimmed)
    .filter((link) => /^(?:https?:\/\/|www\.)[^/?#]/i.test(link));

const whole = (link: string) =>
  /^www\./i.test(link) ? "https://" + link : link;

export type Pasted =
  | { kind: "links"; links: string[]; left: number }
  | { kind: "text"; text: string }
  | { kind: "search" };

/** What a cook means by pasting this into the box on Recipes (U04B-D1). */
export function readPaste(text: string): Pasted {
  const found = linksIn(text);
  const other = found
    .reduce((rest, link) => rest.replace(link, ""), text)
    .trim().length;
  if (found.length && other <= OTHER_WORDS) {
    const links = [...new Set(found.map(whole))];
    return {
      kind: "links",
      links: links.slice(0, AT_ONCE),
      left: Math.max(0, links.length - AT_ONCE),
    };
  }
  const lines = text.split("\n").filter((line) => line.trim()).length;
  return found.length || other > OTHER_WORDS || lines >= LINES
    ? { kind: "text", text }
    : { kind: "search" };
}

/** The link in the box when it holds one and nothing else but punctuation, or null. */
export function typedLink(text: string) {
  const [link] = linksIn(text);
  const only = link && !/[\s\p{L}\p{N}]/u.test(text.trim().replace(link, ""));
  return only ? whole(link) : null;
}

/** Whether it is a link or the start of one, so nobody looks for a title like it. */
export const isLink = (text: string) => /^\s*(?:https?:\/|www\.)/i.test(text);

/** The site of a link, such as `example.com`, the way the server names it. */
export function siteOf(link: string) {
  try {
    return new URL(link).hostname;
  } catch {
    return "The page";
  }
}
