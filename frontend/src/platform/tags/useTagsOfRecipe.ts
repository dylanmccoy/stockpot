import { useCallback, useRef, useState } from "react";
import type { Recipe, Reply } from "../api";
import { useKept } from "../recipes/useKept";
import { plainLetters } from "../recipes/words";
import { errorText, usePanelRequest, whyRefused } from "../usePanelRequest";
import type { RecipeTag } from "./tags";

type Said = {
  words: string;
  /** What went wrong: with the typed tag, or with one that was pressed. */
  failed?: "typed" | "pressed";
};
type Act = {
  method: "POST" | "DELETE";
  path: string;
  body: object;
  /** What to say once it is done. `before` is what the recipe had until then. */
  done: (before: RecipeTag[], now: RecipeTag[]) => string;
  typed?: string;
};

const plain = (name: string) => plainLetters(name).trim().replace(/\s+/g, " ");
const sameLetters = (one: string, other: string) => plain(one) === plain(other);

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

  async function send(what: string, { method, path, body, done, typed }: Act) {
    const key =
      lost.current.what === what ? lost.current.key : crypto.randomUUID();
    lost.current = { what, key };
    const before = now.current;
    try {
      const reply = await write<Reply<"TagsOfRecipe">>(
        url + path,
        method,
        { operation_id: key, ...body },
        ({ tags }) => {
          show(tags);
          if (typed !== undefined)
            // Someone may have typed something else since.
            kept.change((words) => (words === typed ? "" : words));
        },
      );
      if (reply) setSaid({ words: done(before, reply.tags) });
      lost.current = { what: "", key: "" };
    } catch (e) {
      const refusal = whyRefused(e);
      if (refusal) lost.current = { what: "", key: "" };
      if (refusal?.code === "tag_gone") {
        const fresh = await read<Recipe>(url).catch(() => null);
        if (fresh?.tags) show(fresh.tags);
        setSaid({
          words: fresh
            ? "This tag was gone already. These are the tags now."
            : "This tag was gone already.",
        });
        return;
      }
      if (refusal?.code === "recipe_archived") onReload();
      setSaid({
        words: errorText(e),
        failed: typed === undefined ? "pressed" : "typed",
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
  const adding = (name: string, typed?: string) =>
    act("add " + name, {
      method: "POST",
      path: "/tags",
      body: { name },
      typed,
      done: (before, tags) => {
        const had = (tag: RecipeTag) => before.some(({ id }) => id === tag.id);
        // The reply can also have one that someone else added.
        const same = tags.filter((tag) => sameLetters(tag.name, name));
        const added = same.find((tag) => !had(tag));
        if (!added && same.length) return "The recipe has this tag already.";
        return `${added ? `“${added.name}”` : "The tag"} was added.`;
      },
    });
  return {
    typed: kept.shown,
    setTyped: (words: string) => {
      setSaid({ words: "" });
      kept.change(() => words);
    },
    said,
    saving: saving > 0,
    addTyped: () => adding(kept.shown, kept.shown),
    add: ({ name }: RecipeTag) => adding(name),
    takeOff: ({ id, name }: RecipeTag) =>
      act("take off " + id, {
        method: "DELETE",
        path: "/tags/" + encodeURIComponent(id),
        body: {},
        done: () => `“${name}” was taken off.`,
      }),
    /** Forgets what was said, for the next time that the sheet opens. */
    quiet: () => setSaid({ words: "" }),
  };
}
