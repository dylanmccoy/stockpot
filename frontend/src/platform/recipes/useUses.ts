import { useCallback, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { RequestError, type Reply } from "../api";
import { listed } from "../recipe/shoppingWords";
import { renamePage } from "../parts/closeRequests";
import { useVisit } from "../pages/visit";
import { useSteadyLoad } from "./useSteadyLoad";

/** One that comes from the address has no name until the server says which food it is. */
export type PickedFood = Reply<"PickedFood">;
/** What the server last said of the picked foods. */
export type Answer = {
  /** The IDs that it was asked for. */
  of: string;
  /** The foods that are in use now for those. A merged food is the one that was kept. */
  foods: PickedFood[];
  /** The recipes that use all of them, archived ones too. Null when that could not be read. */
  recipes: ReadonlySet<string> | null;
};
export type Uses = {
  picked: PickedFood[];
  /** Null until the server has said which recipes use what is picked. */
  recipes: ReadonlySet<string> | null;
  problem: string;
  /** Whether the address named a food that nobody knows. */
  notFound: boolean;
  /** Leaves out one that is picked already. */
  pick: (food: PickedFood) => void;
  drop: (id: string) => void;
  clear: () => void;
  retry: () => void;
  /** The list was read, or a part of it that was new. */
  again: () => void;
};

/** As many as the server takes. */
export const MOST_FOODS = 10;
const idsOf = (foods: PickedFood[]) => foods.map(({ id }) => id).join(" ");

/** “Butter and Rice (cooked)”. */
export const namesOf = (foods: PickedFood[]) =>
  listed(foods.map(nameOf).map((name) => name || "this food"));
export const nameOf = ({ name, form }: PickedFood) =>
  name && form ? `${name} (${form})` : name;

/**
 * The foods that the listed recipes have to use. They stay in this tab as the search does. An
 * address with `?food=` starts anew with that one, and `onLinked` tells so. Back from a recipe does not.
 */
export function useUses(
  room: RefObject<HTMLElement | null>,
  onLinked: () => void,
): Uses {
  const { library } = useVisit();
  const { key: at, search } = useLocation();
  const [asked, setAsked] = useState(library.current.foods);
  const [notFound, setNotFound] = useState(false);
  /** Whether to ask by now. Before the recipes are in, their foods say nothing. */
  const ready = useRef(false);
  const [opened, setOpened] = useState("");
  if (opened !== at) {
    setOpened(at);
    setNotFound(false);
    const id = new URLSearchParams(search).get("food");
    if (id && library.current.linked !== at) {
      library.current.linked = at;
      ready.current = false;
      setAsked([{ id, name: "", form: "" }]);
      onLinked();
    }
  }
  library.current.foods = asked;

  const change = useCallback((next: PickedFood[]) => {
    ready.current = true;
    setAsked(next);
    // A reload would bring back what was taken away.
    renamePage("/recipes");
  }, []);
  const of = idsOf(asked);
  const now = useRef(of);
  now.current = of;
  const { data, problem, again, retry } = useSteadyLoad<Answer>(
    async (read, before, show) => {
      if (!of || !ready.current) return null;
      const ids = asked.map(({ id }) => "food_id=" + encodeURIComponent(id));
      try {
        const reply = await read<Reply<"RecipesWithFoods">>(
          "/recipe-foods?" + ids.join("&"),
        );
        return (
          reply && {
            of,
            foods: reply.foods,
            recipes: new Set(reply.recipe_ids),
          }
        );
      } catch (e) {
        // Another choice of foods has its own answer.
        if (now.current !== of) return null;
        const known = asked.filter(({ name }) => name);
        if (
          known.length < asked.length &&
          e instanceof RequestError &&
          e.status === 404
        ) {
          change(known);
          setNotFound(true);
          return null;
        }
        // So that the problem is about these foods, and not about those from before.
        if (before?.of !== of) show({ of, foods: asked, recipes: null });
        throw e;
      }
    },
    { key: of, room, initial: library.current.uses },
  );
  library.current.uses = data;

  const answer = data?.of === of ? data : null;
  const picked = answer?.foods ?? asked;
  const pick = (food: PickedFood) => {
    if (picked.some(({ id }) => id === food.id)) return;
    setNotFound(false);
    change([...picked, food]);
  };
  const refresh = useCallback(() => {
    ready.current = true;
    void again();
  }, [again]);
  return {
    picked,
    recipes: answer?.recipes ?? null,
    problem: answer ? problem : "",
    notFound,
    pick,
    drop: (id) => change(picked.filter((food) => food.id !== id)),
    clear: () => change([]),
    retry: () => void retry(),
    again: refresh,
  };
}
