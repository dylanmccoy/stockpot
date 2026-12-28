import { CUTS } from "../foodState";
import { exact, plus, same, times, written } from "../recipe/exact";
import {
  inFigures,
  isNumber,
  linesFrom,
  nameOf,
  reasonOf,
  titlesOf,
  wordsIn,
  type Item,
  type RecipeLine,
} from "./lines";
import { unitSpelled } from "./stockUnit";

/** How many recipes of one line show their words, and how many lines of each. */
const SHOWN = 2;

/** Whether an item asks for exactly what its lines say together, so that they can stand as they are. */
function asksForAll(item: Item) {
  const amounts = linesFrom(item).map(
    ({ measure }) =>
      measure?.amount && times(exact(measure.amount), exact(measure.one)),
  );
  return (
    !!item.amount &&
    amounts.length > 0 &&
    amounts.every((each) => !!each) &&
    same(amounts.reduce(plus), exact(item.amount))
  );
}

/**
 * The words of these items of one recipe, such as “400 g chopped tomatoes”. Where an item asks for
 * another amount they say whose they are: “the recipe has 1 can (15 oz) black beans”.
 */
function wordsOf(items: Item[], most = Infinity) {
  const lines = new Map<string, { text: string; whose: string }>();
  for (const item of items) {
    const all = asksForAll(item);
    const seen = new Map<string, number>();
    for (const { text, recipe } of linesFrom(item)) {
      const whose = recipe === null ? "the recipe has" : `“${recipe}” has`;
      // Two items can be for one line, and one item for two lines that say the same.
      const line = whose + " " + text;
      const time = (seen.get(line) ?? 0) + 1;
      seen.set(line, time);
      const known = lines.get(line + time);
      if (!known || !all)
        lines.set(line + time, { text, whose: all ? "" : whose });
    }
  }
  const told = [...lines.values()];
  const words = told
    .slice(0, most)
    .map(({ text, whose }, i) =>
      whose && whose !== told[i - 1]?.whose ? `${whose} ${text}` : text,
    );
  const more = told.length - words.length;
  return [...words, ...(more > 0 ? [`${more} more`] : [])].join(" + ");
}

const AT_HOME = new Set([...CUTS, "melted", "softened"]);
const [ABOUT] = wordsIn("about");
const SAID_ANYWAY = [...wordsIn("and"), ABOUT];
/** Nobody needs both to see that one is the other. */
const ONE_WORD: Record<string, string> = { kg: "g", ml: "l" };
const NUMBER = /^\d+(?:[.,]\d+)?(?:\/0*[1-9]\d*)?$/;
const isPart = (word: string) => /^\d+\//.test(word);
/** The words to compare. A number is one word, however it is written: “14.5”, “14 1/2” or “29/2”. */
function compared(text: string) {
  const words: string[] = [];
  const said = wordsIn(text.replace(/\bfluid\s+ounces?\b/gi, "fl oz"));
  for (const word of said) {
    if (!NUMBER.test(word)) {
      const unit = unitSpelled(word);
      words.push(ONE_WORD[unit] ?? unit);
      continue;
    }
    const value = exact(word.replace(",", "."));
    const last = words[words.length - 1];
    if (isPart(word) && value[0] < value[1] && /^\d+$/.test(last ?? ""))
      words[words.length - 1] = written(plus(exact(last), value));
    else words.push(written(value));
  }
  return words;
}
/** “2-3” or “2 to 3”, with a fraction on either side. */
const RANGE = /^\D{0,8}[\d\s/.½¼¾⅓⅔⅛⅜⅝⅞]+(?:-|–|—|to|or)\s*[\d½¼¾⅓⅔⅛⅜⅝⅞]/;

/** What is left of a line without what is done to the food at home. */
function bare(text: string) {
  const [first, ...parts] = inFigures(text).split(/,(?!\d)/);
  const isCut = (part: string) =>
    (part.toLowerCase().match(/[\p{L}\d]+/gu) ?? []).every((word) =>
      AT_HOME.has(word),
    );
  return [first, ...parts.filter((part) => !isCut(part))]
    .join(" ")
    .replace(/\b(?:to taste|as needed)\b/gi, "");
}

/** These words without the number, or the range, that the line begins with. “1 dozen” is one number. */
function withoutNumber(words: string[], text: string) {
  const start = words[0] === ABOUT ? 1 : 0;
  if (!isNumber(words[start] ?? "")) return words;
  const to = ["to", "or"].includes(words[start + 1]) ? start + 2 : start + 1;
  const isRange = RANGE.test(text) && isNumber(words[to] ?? "");
  const end = (isRange ? to : start) + 1;
  return words.slice(words[end] === "dozen" ? end + 1 : end);
}
/** Without the size of its package, once: “1 carton (1 l) 1% milk” has another 1. */
function withoutSize(words: string[], size: string | null | undefined) {
  const at = size ? words.indexOf(size) : -1;
  return words.filter((_, i) => i !== at);
}

/**
 * Whether a line of a recipe says something that decides what one buys and the title does not say.
 * `title` has the words of this item's own amount: in “400 g black beans + 2 cans” the 400 g are no cans.
 */
function saysMore(item: Item, line: RecipeLine, title: string[]) {
  const { food } = item;
  const known = new Set([
    // A number of the title is an amount, and “2% milk” is none.
    ...title.filter((word) => !food || !isNumber(word)),
    ...compared(nameOf(food, item)),
    ...compared(line.beside.join(" ")),
    ...SAID_ANYWAY,
  ]);
  const text = bare(line.text);
  const words = compared(text);
  const left = item.amount
    ? withoutSize(withoutNumber(words, text), line.measure?.size)
    : words;
  return left.some((word) => !known.has(word));
}

/** The reasons of a line, each once. A recipe is named with its words where they say more than the title. */
export function reasonsOf(items: Item[], me: string): string[] {
  const groups = new Map<string, { reason: string; items: Item[] }>();
  for (const item of items) {
    const reason = reasonOf(item, me);
    const about = item.recipe?.id ?? reason;
    const group = groups.get(about);
    if (!group) groups.set(about, { reason, items: [item] });
    else {
      group.items.push(item);
      // A recipe that needs it for sure in one place is named without a doubt.
      if (reason === item.recipe?.title) group.reason = reason;
    }
  }
  const title = new Map(
    titlesOf(items).flatMap(({ words, of }) => {
      const said = compared(words);
      return of.map((item) => [item, said] as const);
    }),
  );
  let told = 0;
  return [...groups.values()].map(({ reason, items }) => {
    const says = items.some((item) =>
      linesFrom(item).some((line) => saysMore(item, line, title.get(item)!)),
    );
    if (!says) return reason;
    return `${reason}: ${told++ < SHOWN ? wordsOf(items, SHOWN) : "see details"}`;
  });
}

/** Why one item is there, with all that its recipe says of it. */
export const allOf = (item: Item, me: string) =>
  [reasonOf(item, me), wordsOf([item])].filter(Boolean).join(": ");
