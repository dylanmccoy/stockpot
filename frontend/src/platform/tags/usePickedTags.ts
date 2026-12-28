import { useMemo, useState } from "react";
import { useVisit } from "../pages/visit";
import type { ListedRecipe } from "../recipes/OtherRecipes";
import type { CardRecipe } from "../recipes/words";
import type { RecipeTag } from "./tags";

/** A change of one tag on every recipe. */
export type TagChange = {
  id: string;
  /** What the recipes have in its place: the same tag under a new name, another one, or none. */
  now: RecipeTag | null;
};
export type PickedTags = {
  picked: RecipeTag[];
  pick: (tag: RecipeTag) => void;
  drop: (id: string) => void;
  clear: () => void;
};

const idOnly = ({ id, name }: RecipeTag): RecipeTag => ({ id, name });
/** What a list of tags is after a change, each one once. */
export function changed(tags: RecipeTag[], { id, now }: TagChange) {
  if (!tags.some((tag) => tag.id === id)) return tags;
  const next = tags.flatMap((tag) =>
    tag.id !== id ? [tag] : now ? [idOnly(now)] : [],
  );
  return next.filter(
    (tag, at) => next.findIndex((each) => each.id === tag.id) === at,
  );
}
/** The same for a list of recipes. One without the tag stays the same object. */
export const changedIn = <T extends CardRecipe | ListedRecipe>(
  recipes: T[],
  change: TagChange,
) =>
  recipes.map((recipe) => {
    const tags = changed(recipe.tags, change);
    return tags === recipe.tags ? recipe : { ...recipe, tags };
  });

/** Whether a recipe has every one of these tags. */
export const hasAll = (recipe: { tags: RecipeTag[] }, tags: RecipeTag[]) =>
  tags.every(({ id }) => recipe.tags.some((tag) => tag.id === id));

/**
 * The tags that the listed recipes have to have. They stay in this tab as the search does. Each shows
 * the name that the cards have for it, which another device may have changed.
 */
export function usePickedTags(recipes: CardRecipe[] | null) {
  const { library } = useVisit();
  const [asked, setAsked] = useState(library.current.tags);
  const picked = useMemo(() => {
    if (!asked.length || !recipes) return asked;
    const names = new Map(
      recipes.flatMap(({ tags }) => tags.map(({ id, name }) => [id, name])),
    );
    return asked.map(({ id, name }) => ({ id, name: names.get(id) ?? name }));
  }, [asked, recipes]);
  library.current.tags = picked;
  const change = (next: RecipeTag[]) => {
    // Also for a request that ends after its page was left.
    library.current.tags = next;
    setAsked(next);
  };
  return {
    picked,
    pick: (tag: RecipeTag) => {
      if (!picked.some(({ id }) => id === tag.id))
        change([...picked, idOnly(tag)]);
    },
    drop: (id: string) => change(picked.filter((tag) => tag.id !== id)),
    clear: () => change([]),
    changed: (made: TagChange) => change(changed(library.current.tags, made)),
  };
}
