/** What `GET /catalog/attention` returns: the lines that need a person, and the foods to choose. */
export type OpenRecipe = {
  id: string;
  title: string;
  lines: Array<{
    id: string;
    text: string;
    /** One for each choice without a food. None if someone has to look at the line itself. */
    foods: Array<{ food: string; requirement: number; choice: number }>;
  }>;
};
/** One choice without a food. `requirement` and `choice` are places in the line's reading. */
export type Place = {
  recipe: { id: string; title: string };
  line: { id: string; text: string };
  food: string;
  requirement: number;
  choice: number;
};
/** A word that names no food yet. */
export type OpenWord = { word: string; places: Place[]; recipes: number };

const inOrder = new Intl.Collator(undefined, { sensitivity: "base" }).compare;
const sameWord = (food: string) =>
  food.trim().replace(/\s+/g, " ").toLocaleLowerCase();

/** The words of all recipes, those of most recipes first, and the recipes whose lines have to be looked at. */
export function openWords(recipes: OpenRecipe[]) {
  const words = new Map<string, OpenWord>();
  const unread: OpenRecipe[] = [];
  const sorted = [...recipes].sort(
    (a, b) => inOrder(a.title, b.title) || (a.id < b.id ? -1 : 1),
  );
  for (const { id, title, lines } of sorted) {
    const seen = new Set<string>();
    for (const { foods, ...line } of lines)
      for (const { food, requirement, choice } of foods) {
        const key = sameWord(food);
        const word = words.get(key) ?? { word: food, places: [], recipes: 0 };
        words.set(key, word);
        word.places.push({
          recipe: { id, title },
          line,
          food,
          requirement,
          choice,
        });
        if (!seen.has(key)) word.recipes++;
        seen.add(key);
      }
    const open = lines.filter(({ foods }) => !foods.length);
    if (open.length) unread.push({ id, title, lines: open });
  }
  return {
    words: [...words.values()].sort(
      (a, b) => b.recipes - a.recipes || inOrder(a.word, b.word),
    ),
    unread,
  };
}
