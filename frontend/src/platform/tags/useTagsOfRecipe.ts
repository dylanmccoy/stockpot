import { useCallback, useEffect, useRef, useState } from "react";
import type { Body, Recipe, Reply } from "../api";
import { useKept } from "../recipes/useKept";
import { errorText, usePanelRequest, whyRefused } from "../usePanelRequest";
import { sameName, type RecipeTag } from "./tags";

type Said = {
  words: string;
  /** What went wrong: with the typed tag, or with one that was pressed. */
  failed?: "typed" | "pressed";
};
type Sent<T extends "TagRecipe" | "UntagRecipe"> = Omit<
  Body<T>,
  "operation_id"
>;
type Act = {
  method: "POST" | "DELETE";
  path: string;
  body: Sent<"TagRecipe"> | Sent<"UntagRecipe">;
  /**
   * What to say once it is done, or null if the recipe has it otherwise again. That can be after a
   * lost answer, as the server does nothing twice. `before` is what the recipe had until then.
   */
  done: (
    before: RecipeTag[],
    now: RecipeTag[],
    again: boolean,
  ) => string | null;
  /** What to say if it is otherwise again. */
  undone: string;
  /** What was in the box. It goes once the server has the tag. */
  typed?: string;
};

/** The recipe page on screen, for a change of its tags that ends after its own visit. */
let onScreen: {
  recipe: string;
  /** Shows the tags, if there are new ones, and what is kept. */
  got: (tags?: RecipeTag[]) => void;
} | null = null;

/**
 * Changes the tags of one recipe, one at a time and in the order of the presses. Each reply has all
 * tags of the recipe, so the last one is what the server has. What is typed stays in this tab until
 * the server has it.
 */
export function useTagsOfRecipe(
  recipe: Recipe,
  onTags: (tags: RecipeTag[]) => void,
  onReload: () => void,
) {
  const { read, write } = usePanelRequest();
  const kept = useKept<string>("new-tag:" + recipe.id, "");
  const [saving, setSaving] = useState(0);
  const [said, setSaid] = useState<Said>({ words: "" });
  /**
   * The typed tag that was sent and that nobody knows about: its answer is on the way, or it was
   * lost and the recipe could not be read after it. Kept as long as the words themselves.
   */
  const {
    shown: unsure,
    latest: latestUnsure,
    change: keepUnsure,
    refresh: refreshUnsure,
  } = useKept<string>("unsure-tag:" + recipe.id, "");
  const setUnsure = (words: string) => keepUnsure(() => words);
  const now = useRef<RecipeTag[]>([]);
  now.current = recipe.tags ?? [];
  const queue = useRef(Promise.resolve());
  const waiting = useRef(new Set<string>());
  /** What got no answer. Only the same thing sent next is the same request again. */
  const lost = useRef({ what: "", key: "" });
  const url = "/recipes/" + encodeURIComponent(recipe.id);

  const show = useCallback(
    (tags: RecipeTag[]) => {
      now.current = tags;
      onTags(tags);
    },
    [onTags],
  );

  const { refresh } = kept;
  useEffect(() => {
    const here = {
      recipe: recipe.id,
      got: (tags?: RecipeTag[]) => {
        if (tags) show(tags);
        refresh();
        refreshUnsure();
      },
    };
    onScreen = here;
    return () => {
      if (onScreen === here) onScreen = null;
    };
  }, [recipe.id, show, refresh, refreshUnsure]);

  /** Empties the box, unless someone typed something else since. */
  const used = (typed: string | undefined) =>
    typed !== undefined &&
    kept.change((words) => (words === typed ? "" : words));

  /** Another visit of this recipe can be on screen by now. */
  function arrived(tags?: RecipeTag[]) {
    if (tags) show(tags);
    if (onScreen?.recipe === recipe.id) onScreen.got(tags);
  }

  async function send(
    what: string,
    { method, path, body, done, undone, typed }: Act,
  ) {
    const again = lost.current.what === what;
    const key = again ? lost.current.key : crypto.randomUUID();
    lost.current = { what, key };
    const before = now.current;
    // An earlier try may have been saved, whatever becomes of this one.
    const doubted = !!typed && latestUnsure() === typed;
    if (typed) setUnsure(typed);
    arrived();
    try {
      const reply = await write<Reply<"TagsOfRecipe">>(
        url + path,
        method,
        { operation_id: key, ...body },
        ({ tags }) => {
          if (done(before, tags, again)) used(typed);
          setUnsure("");
          arrived(tags);
        },
      );
      if (reply) {
        const words = done(before, reply.tags, again);
        setSaid(words ? { words } : { words: undone, failed: "pressed" });
      }
      lost.current = { what: "", key: "" };
    } catch (e) {
      const refusal = whyRefused(e);
      if (refusal) lost.current = { what: "", key: "" };
      if (refusal && typed && !doubted) setUnsure("");
      const gone = refusal?.code === "tag_gone";
      if (!refusal || gone) {
        const fresh = await read<Recipe>(url).catch(() => null);
        // The answer was lost, but the server may have done it.
        const words = !refusal && fresh?.tags && done(before, fresh.tags, true);
        if (words) {
          lost.current = { what: "", key: "" };
          used(typed);
        }
        if (fresh) setUnsure("");
        arrived(fresh?.tags);
        if (words) return setSaid({ words });
        if (gone)
          return setSaid({
            words: fresh
              ? "This tag was gone already. These are the tags now."
              : "This tag was gone already.",
          });
      }
      if (refusal?.code === "recipe_archived") onReload();
      setSaid({
        words: errorText(e),
        failed: method === "POST" ? "typed" : "pressed",
      });
    }
  }
  function act(what: string, details: Act) {
    // A second press while the first is on its way asks for nothing new.
    if (waiting.current.has(what)) return;
    waiting.current.add(what);
    setSaving((count) => count + 1);
    queue.current = queue.current
      .then(() => send(what, details))
      .finally(() => {
        waiting.current.delete(what);
        setSaving((count) => count - 1);
      });
  }
  const adding = (name: string) =>
    act("add " + name, {
      method: "POST",
      path: "/tags",
      body: { name } satisfies Sent<"TagRecipe">,
      // An offer has the typed letters, so they are used up too.
      typed: kept.shown,
      undone: "The recipe does not have this tag any more. Add it again.",
      done: (before, tags, again) => {
        const had = (tag: RecipeTag) => before.some(({ id }) => id === tag.id);
        // The reply can also have one that someone else added.
        const same = tags.filter((tag) => sameName(tag.name, name));
        const added = same.find((tag) => !had(tag));
        if (added) return `“${added.name}” was added.`;
        if (same.length) return "The recipe has this tag already.";
        // The server knows it by another spelling.
        if (!again && !tags.every(had)) return "The tag was added.";
        return again ? null : "The recipe has this tag already.";
      },
    });
  return {
    typed: kept.shown,
    setTyped: (words: string) => {
      setSaid({ words: "" });
      kept.change(() => words);
    },
    said,
    /** Whether nobody knows if the server has what is in the box. */
    unsure: !!unsure && unsure === kept.shown,
    saving: saving > 0,
    addTyped: () => adding(kept.shown),
    add: ({ name }: RecipeTag) => adding(name),
    takeOff: ({ id, name }: RecipeTag) =>
      act("take off " + id, {
        method: "DELETE",
        path: "/tags/" + encodeURIComponent(id),
        body: {},
        undone: `“${name}” is on the recipe again.`,
        done: (_, tags) =>
          tags.some((tag) => tag.id === id) ? null : `“${name}” was taken off.`,
      }),
    /** Forgets what was said, for the next time that the sheet opens. */
    quiet: () => setSaid({ words: "" }),
  };
}
