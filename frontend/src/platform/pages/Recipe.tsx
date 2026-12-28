import { useCallback, useRef, useState } from "react";
import { Outlet, useOutletContext, useParams } from "react-router-dom";
import type { Recipe as Saved } from "../api";
import type { EditRequest } from "../RecipePage";
import type { RecipeTag } from "../tags/tags";
import { LateSaveContext } from "../usePanelRequest";
import { PageState } from "./PageState";
import { useLoad } from "./useLoad";
import { useVisit } from "./visit";

type Shared = {
  recipe: Saved;
  /** Shows what a save returned, or what someone else saved. */
  show: (recipe: Saved) => void;
  /** Shows the tags that the recipe has now. */
  setTags: (tags: RecipeTag[]) => void;
  /** Reads the recipe again. What is on screen stays until then. */
  reload: () => Promise<void>;
  /** Why the last reload failed. */
  error: string;
  /** What to start the editor with, once. */
  request: EditRequest | null;
  setRequest: (request: EditRequest | null) => void;
};

/** The recipe in the address, for the pages inside this one. */
export const useRecipe = () => useOutletContext<Shared>();

/** Reads a recipe once for all of its pages: reading, editing, history, converting and text. */
export function Recipe() {
  const { id = "" } = useParams();
  return <OpenRecipe key={id} id={id} />;
}

function OpenRecipe({ id }: { id: string }) {
  const { saved } = useVisit();
  const [given] = useState(() => {
    const recipe = saved.current;
    saved.current = null;
    return recipe?.id === id ? recipe : null;
  });
  const [request, setRequest] = useState<EditRequest | null>(null);
  const loaded = useLoad(
    (read) => read<Saved>("/recipes/" + encodeURIComponent(id)),
    { initial: given },
  );
  const { data, set, again } = loaded;
  const latest = useRef(data);
  latest.current = data;
  const reading = useRef(0);
  const reload = useCallback(async () => {
    reading.current++;
    await again();
    reading.current--;
  }, [again]);
  const show = useCallback(
    // The reply to a save leaves its tags out, which it never changes.
    (next: Saved) => set({ tags: latest.current?.tags, ...next }),
    [set],
  );
  const setTags = useCallback(
    (tags: RecipeTag[]) => {
      if (!latest.current) return;
      set({ ...latest.current, tags });
      // `set` gives up a read on its way, and that was about more than tags.
      if (reading.current) void reload();
    },
    [set, reload],
  );
  if (loaded.state !== "ready")
    return (
      <PageState
        title="Recipe"
        words="Loading the recipe…"
        {...loaded}
        onRetry={() => void loaded.again()}
      />
    );
  const shared: Shared = {
    recipe: loaded.data,
    show,
    setTags,
    reload,
    error: loaded.error,
    request,
    setRequest,
  };
  return (
    // Someone may leave the editor for another page of this recipe while it saves.
    <LateSaveContext.Provider value={() => void reload()}>
      <Outlet context={shared} />
    </LateSaveContext.Provider>
  );
}
