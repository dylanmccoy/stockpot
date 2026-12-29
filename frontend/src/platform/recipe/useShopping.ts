import { useEffect, useMemo, useRef, useState } from "react";
import type { Body, Reply, Recipe } from "../api";
import { say } from "../parts/Toast";
import { errorText, isFinal, usePanelRequest } from "../usePanelRequest";
import { addedWords } from "./shoppingWords";
import { choicesOf } from "./planView";
import { sameScale } from "./servings";
import type { AmountsOnPage } from "./useAmounts";

type Add = {
  /** Kept until the server has answered, so that trying again adds nothing twice. */
  id: string;
  of: string;
  /** Whether it was for a cook, and what was missing then. */
  cooking: boolean;
  lacked: string;
  scale: string;
  /** What was asked for. The same press never asks for anything else. */
  recipes: Body<"AddRecipes">["recipes"];
  /** The words that this left out. */
  left: string[];
  state: "adding" | "failed" | "added";
  items: Reply<"AddedToList">["items"];
};

/**
 * Puts what a recipe lacks on the shopping list, and takes it off again. `added` is what the last
 * press did. It is null again after Undo and once the page shows other servings or another
 * revision, because the list then says something else. When a cook starts or ends it stays, unless
 * something else is missing for the foods of that. It asks for the foods that this person saved
 * for the recipe, or for those of the cook that is on.
 */
export function useShopping(
  recipe: Recipe,
  scale: string,
  { cook, cooking }: Pick<AmountsOnPage["plan"], "cook" | "cooking">,
  summary: AmountsOnPage["shown"]["summary"],
) {
  const { write } = usePanelRequest();
  const [last, setLast] = useState<Add | null>(null);
  const [problem, setProblem] = useState("");
  const [undoing, setUndoing] = useState(false);
  const newest = useRef<Add | null>(null);
  const keep = (next: Add | null) => {
    newest.current = next;
    setLast(next);
  };
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const chosen = cooking || cook?.version ? cook : null;
  const choices = useMemo(
    () => (chosen ? choicesOf(chosen, cooking) : {}),
    [chosen, cooking],
  );
  const of = useMemo(
    () => JSON.stringify([recipe.revision_id, cooking, choices]),
    [recipe.revision_id, cooking, choices],
  );
  const lacked = useMemo(
    () =>
      JSON.stringify([recipe.revision_id, summary?.missing, summary?.unsure]),
    [recipe.revision_id, summary],
  );
  const applies =
    !!last &&
    (last.of === of ||
      (last.cooking !== cooking && !!summary && last.lacked === lacked)) &&
    sameScale(last.scale, scale);
  const add = applies ? last : null;

  async function undo(done: Add, key: string) {
    setProblem("");
    setUndoing(true);
    const body: Body<"platform_app__shopping_recipes__Undo"> = {
      add_operation_id: done.id,
    };
    try {
      const reply = await write<Reply<"TakenOffList">>(
        "/shopping-list/recipes/undo",
        "POST",
        { operation_id: key, ...body },
      );
      if (!reply) return;
      if (newest.current?.id === done.id) keep(null);
      say("The shopping list is as it was before");
    } catch (e) {
      const why = isFinal(e)
        ? errorText(e)
        : "Undo got no answer. Try it again.";
      // The strip may be gone, or be about other servings by now.
      if (newest.current?.id === done.id && here.current) setProblem(why);
      say(why, isFinal(e) ? undefined : () => void undo(done, key));
    } finally {
      if (here.current) setUndoing(false);
    }
  }

  async function send(left: string[]) {
    const mine: Add =
      add?.state === "failed"
        ? { ...add, state: "adding" }
        : {
            ...{ id: crypto.randomUUID(), of, scale, left },
            ...{ cooking, lacked },
            ...{ state: "adding", items: [] },
            recipes: [
              {
                ...{ recipe_id: recipe.id, scale },
                ...choices,
              } as Add["recipes"][number],
            ],
          };
    keep(mine);
    setProblem("");
    const body: Body<"AddRecipes"> = { recipes: mine.recipes };
    try {
      const reply = await write<Reply<"AddedToList">>(
        "/shopping-list/recipes",
        "POST",
        { operation_id: mine.id, ...body },
      );
      if (!reply) return;
      const done: Add = { ...mine, state: "added", items: reply.items };
      if (newest.current?.id === mine.id) keep(done);
      const changed = reply.items.some((item) => item.result !== "kept");
      const key = crypto.randomUUID();
      say(
        addedWords(reply.items, mine.left),
        changed ? () => void undo(done, key) : undefined,
      );
    } catch (e) {
      if (newest.current?.id !== mine.id) return;
      // A refused one saved nothing, so the next press is a new one.
      keep(isFinal(e) ? null : { ...mine, state: "failed" });
      setProblem(
        isFinal(e)
          ? errorText(e)
          : "The shopping list got no answer. Trying again adds nothing twice.",
      );
    }
  }

  return {
    adding: add?.state === "adding",
    /** The last press got no answer. `add` sends the same one again. */
    unanswered: add?.state === "failed",
    added: add?.state === "added" ? add : null,
    undoing,
    problem: !last || applies ? problem : "",
    add: (left: string[]) => void send(left),
  };
}
