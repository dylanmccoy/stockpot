import { useEffect, useRef, useState } from "react";
import type { RecipeFormatName as Format } from "../RecipeProse";
import { usePanelRequest, whyRefused } from "../usePanelRequest";

type ViewPreference = {
  version: number;
  format: Format;
  recipe_id?: string;
  recipe_override?: Format | null;
  effective?: Format;
};
type PendingWrite = { operation_id: string; body: Record<string, unknown> };

/** The two ways to read a recipe, as its tabs name them. */
export const VIEW_NAME: Record<Format, string> = {
  traditional: "Recipe",
  engineering: "Diagram",
};

const viewPath = (recipeId: string) =>
  "/preferences/recipe-view?recipe_id=" + encodeURIComponent(recipeId);

/**
 * Whether the page shows the recipe or its diagram. `show` switches for this visit only. The saves
 * of “How this recipe opens” are the only writes. Use it once for each recipe, under its `key`.
 */
export function useRecipeView(recipeId: string) {
  const [view, setView] = useState<ViewPreference | null>(null);
  const [temporary, setTemporary] = useState<Format | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [busy, setBusy] = useState(false);
  // Each write keeps its own key, so a retry can be offered as a button.
  const { read, write: put } = usePanelRequest();
  const saved = view?.effective ?? "traditional";
  const shown = temporary ?? saved;
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  function load() {
    setLoadFailed(false);
    return read<ViewPreference>(viewPath(recipeId)).then(
      (next) => {
        if (next && here.current) setView(next);
      },
      () => {
        if (here.current) setLoadFailed(true);
      },
    );
  }
  useEffect(() => {
    void load();
    // It reads only the recipe's ID.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipeId]);

  async function send(body: Record<string, unknown>, operation_id: string) {
    setBusy(true);
    setMessage("");
    try {
      const next = await put<ViewPreference>(
        "/preferences/recipe-view",
        "PATCH",
        { ...body, operation_id },
      );
      if (!next || !here.current) return;
      setPending(null);
      setView((old) => {
        const override =
          "recipe_id" in body
            ? (body.recipe_format as Format | null)
            : (old?.recipe_override ?? null);
        return {
          version: next.version,
          format: next.format,
          recipe_override: override,
          effective: override ?? next.format,
        };
      });
      // Clearing restores the default. Other saves keep what the reader sees.
      if (body.recipe_format === null) setTemporary(null);
    } catch (e) {
      if (!here.current) return;
      if (whyRefused(e)?.stale) {
        setPending(null);
        setTemporary(shown);
        setMessage(
          "Preferences changed elsewhere. Your current view is kept. Save again to apply it.",
        );
        setView(null);
        await load();
      } else {
        setPending({ operation_id, body });
        setMessage("Save failed. Retry sends the same change.");
      }
    } finally {
      if (here.current) setBusy(false);
    }
  }
  const write = (body: Record<string, unknown>) => {
    if (view)
      void send({ version: view.version, ...body }, crypto.randomUUID());
  };

  return {
    shown,
    show(format: Format) {
      setTemporary(format);
      setMessage("");
    },
    busy,
    loadFailed,
    load,
    message,
    /** What is saved, or null while nobody knows. */
    saved: view && {
      forRecipe: view.recipe_override ?? null,
      usual: view.format,
      opens: saved,
    },
    saveForRecipe: (format: Format | null) =>
      write({ recipe_id: recipeId, recipe_format: format }),
    saveForAll: () => write({ format: shown }),
    retry: pending && (() => void send(pending.body, pending.operation_id)),
  };
}
export type RecipeView = ReturnType<typeof useRecipeView>;
