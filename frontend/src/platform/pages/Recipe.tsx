import { useState } from "react";
import { Outlet, useOutletContext, useParams } from "react-router-dom";
import type { Recipe as Saved } from "../api";
import type { EditRequest } from "../RecipePage";
import { LateSaveContext } from "../usePanelRequest";
import { PageState } from "./PageState";
import { useLoad } from "./useLoad";
import { useVisit } from "./visit";

type Shared = {
  recipe: Saved;
  /** Shows what a save returned, or what someone else saved. */
  show: (recipe: Saved) => void;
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
    show: loaded.set,
    reload: loaded.again,
    error: loaded.error,
    request,
    setRequest,
  };
  return (
    // Someone may leave the editor for another page of this recipe while it saves.
    <LateSaveContext.Provider value={() => void loaded.again()}>
      <Outlet context={shared} />
    </LateSaveContext.Provider>
  );
}
