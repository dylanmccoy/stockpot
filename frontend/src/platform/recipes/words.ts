import type { Reply } from "../api";

export type ShownRecipe = Reply<"SummarizedRecipe">;
/** A recipe on its card. Until it has a `status`, nobody knows what it lacks. */
export type CardRecipe =
  ShownRecipe | (Reply<"RecipeCard"> & { status?: undefined });
export type ImportLink = Reply<"ImportLink">;

const things = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

/** Without its first capital, unless it has another one, as in “Monterey Jack”. */
export const plainName = (name: string) =>
  /\p{Lu}/u.test(name.slice(1))
    ? name
    : name.charAt(0).toLocaleLowerCase() + name.slice(1);

/** What a recipe, or a plan of the week, says about its foods. */
type Lacking = Pick<
  ShownRecipe,
  "status" | "food_count" | "missing_count" | "unsure_count"
> & { missing: Array<{ name: string }> };

const mostlyMissing = ({
  missing_count,
  food_count,
}: Pick<Lacking, "missing_count" | "food_count">) =>
  missing_count >= 3 && missing_count * 2 > food_count;

/** The names that `foodLine` may show, for whoever measures them. */
export const shownNames = (recipe: Lacking) =>
  recipe.status !== "missing" || mostlyMissing(recipe)
    ? []
    : recipe.missing.map((food) => plainName(food.name));

/** Whether a line has room for these names and the number of `others`. */
export type Fits = (names: string[], others: number) => boolean;

/** One line about what a recipe lacks. */
export function foodLine(recipe: Lacking, fits: Fits = () => true) {
  const { status, missing_count, food_count, unsure_count } = recipe;
  if (status === "ready") return "You have everything";
  if (status === "unsure")
    return unsure_count
      ? "Not sure about " + things(unsure_count, "food")
      : "Not sure what it needs";
  if (mostlyMissing(recipe)) return `Missing ${missing_count} of ${food_count}`;
  const names = shownNames(recipe);
  for (let shown = names.length; shown; shown--) {
    const others = names.length - shown;
    const named = names.slice(0, shown);
    if (fits(named, others))
      return `Missing ${named.join(", ")}${others ? " +" + others : ""}`;
  }
  return "Missing " + things(missing_count, "thing");
}

/** The line about food while nobody knows, and once the stock could not be checked. */
export const CHECKING = "Checking stock…";
export const NOT_CHECKED = "Stock not checked";

export function minutesText(minutes: number | null) {
  if (minutes === null) return "";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && `${hours} hr`, (rest || !hours) && `${rest} min`]
    .filter(Boolean)
    .join(" ");
}

/** How the household liked it, for a desktop. */
export function historyText({ cooked_count, clean_plates_count }: CardRecipe) {
  if (!cooked_count) return "New";
  if (!clean_plates_count) return "";
  const times = ["once", "twice"][clean_plates_count - 1];
  return "Clean plates " + (times ?? `${clean_plates_count} times`);
}

/** Letters as a cook types them: no case, accents or curly apostrophes. */
export const plainLetters = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[‘’ʼ`´]/g, "'")
    .toLowerCase();

const CARRY_ON = "Carry on. It shows up here when it is done.";

/** What there is to check in an import, or null while nobody has counted. */
export const toCheck = ({ doubt_count, review_reasons }: ImportLink) =>
  doubt_count === null || review_reasons === null
    ? null
    : doubt_count + review_reasons.length;

/** What a link's card says at its stage: its title, and a line under it. */
export function linkWords(link: ImportLink): [title: string, line: string] {
  const site = link.site ?? "The page";
  const title = link.title || "Recipe without a name";
  switch (link.stage) {
    case "waiting":
      return ["Waiting to read " + site, CARRY_ON];
    case "reading":
      return ["Reading the page", `${site}. ${CARRY_ON}`];
    case "question":
      return ["You imported this page before", link.matches[0]?.title ?? ""];
    case "failed":
      return [
        site + " could not be imported",
        [
          link.reason,
          link.retries_left
            ? ""
            : "It was tried again three times. You can paste the text instead.",
        ]
          .filter(Boolean)
          .join(" "),
      ];
    case "ready_to_check": {
      const count = toCheck(link);
      return [
        title,
        count === null
          ? "Ready to check"
          : count
            ? things(count, "thing") + " to check"
            : "Nothing found to check. Look it over, then save it.",
      ];
    }
    case "saved":
      return [title + " is saved", "Nothing to check"];
  }
}

const TITLES = new Intl.Collator(undefined, { sensitivity: "base" });
/** The order of titles, whatever the case or accents. */
export const byTitle = <T extends { id: string; title: string }>(a: T, b: T) =>
  TITLES.compare(a.title, b.title) || (a.id < b.id ? -1 : 1);

/** The server's words as a sentence. */
export const sentence = (why: string) => why.replace(/\.?$/, ".");
