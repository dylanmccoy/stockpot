import { useEffect, useState } from "react";
import type { Recipe } from "../api";
import { Button } from "../parts/Button";
import { Close, Dialog } from "../parts/Dialog";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { say } from "../parts/Toast";
import { errorText, usePanelRequest, whyRefused } from "../usePanelRequest";
import { listed } from "./shoppingWords";

type Question = {
  recipe: Recipe;
  open: boolean;
  onClose: () => void;
  /** Reads the recipe again, because someone changed it. */
  onReload: () => void;
  returnTo: () => HTMLElement | null;
};
type Dependencies = {
  dependent_recipes?: Array<{ title: string }>;
  dependent_meals?: Array<{ name: string }>;
  dependent_prompt_exchanges: unknown[];
};

const archivePath = (recipe: Recipe, action: string) =>
  `/recipes/${encodeURIComponent(recipe.id)}/${action}`;

/** Takes a recipe back out of the archive. `run` keeps the reason if that did not work. */
export function useUnarchive(onChange: (recipe: Recipe) => void) {
  const { write, run, busy, error } = usePanelRequest();
  return {
    busy,
    error,
    unarchive: (recipe: Recipe) =>
      run(async () => {
        const next = await write<Recipe>(
          archivePath(recipe, "unarchive"),
          "POST",
          { base_revision: recipe.revision_id },
        );
        if (next) onChange(next);
      }),
  };
}

/** Why it did not work. A recipe that someone else changed is read again first. */
function Refused({
  error,
  stale,
  onReload,
}: {
  error: string;
  stale: boolean;
  onReload: () => void;
}) {
  return (
    error && (
      <div className="grid justify-items-start gap-2">
        <Problem>{error}</Problem>
        {stale && <Button onClick={onReload}>Load the latest recipe</Button>}
      </div>
    )
  );
}

/** Asks before it archives, and says who still uses the recipe. */
export function ArchiveDialog({
  recipe,
  open,
  onClose,
  onReload,
  returnTo,
  onArchived,
}: Question & { onArchived: (recipe: Recipe) => void }) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [uses, setUses] = useState<Dependencies | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setUses(null);
    setError("");
    read<Dependencies>(archivePath(recipe, "dependencies")).then(
      (found) => current && setUses(found),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
    // Only opening it asks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, recipe.revision_id]);
  const recipes = (uses?.dependent_recipes ?? []).map((each) => each.title);
  const meals = (uses?.dependent_meals ?? []).map((each) => each.name);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Archive this recipe?"
      description="It leaves your recipes and new meals. You can unarchive it at any time, and its variants and history stay."
      returnTo={returnTo}
      actions={
        <>
          <Close>
            <Button>Keep it</Button>
          </Close>
          <Button
            look="main"
            disabled={!uses}
            busy={busy && "Archiving…"}
            onClick={() =>
              void run(async () => {
                setStale(false);
                try {
                  const next = await write<Recipe>(
                    archivePath(recipe, "archive"),
                    "POST",
                    { base_revision: recipe.revision_id },
                  );
                  if (next) onArchived(next);
                } catch (e) {
                  setStale(!!whyRefused(e)?.stale);
                  throw e;
                }
              })
            }
          >
            Archive
          </Button>
        </>
      }
    >
      {!uses && !error && <p role="status">Looking at what uses it…</p>}
      {recipes.length > 0 && (
        <p>
          {listed(recipes)} {recipes.length > 1 ? "link" : "links"} to it and
          will show it as archived.
        </p>
      )}
      {meals.length > 0 && (
        <p>
          {listed(meals)} {meals.length > 1 ? "use" : "uses"} it and will ask
          you to unarchive, replace or leave it out.
        </p>
      )}
      {!!uses?.dependent_prompt_exchanges.length && (
        <p>Unfinished work on its diagram waits until you unarchive it.</p>
      )}
      <Refused error={error} stale={stale} onReload={onReload} />
    </Dialog>
  );
}

/** Makes a copy that has its own history, and opens it. */
export function VariantDialog({
  recipe,
  open,
  onClose,
  onReload,
  returnTo,
  onMade,
}: Question & { onMade: (recipe: Recipe) => void }) {
  const { write, run, busy, error } = usePanelRequest();
  const [title, setTitle] = useState("");
  const [stale, setStale] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Make a variant"
      description={`A copy of “${recipe.document.title}” that you can change on its own. This recipe stays as it is.`}
      returnTo={returnTo}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            setStale(false);
            try {
              const made = await write<Recipe>(
                archivePath(recipe, "variants"),
                "POST",
                {
                  ...{ base_revision: recipe.revision_id, reason: null },
                  ...{ revision_id: recipe.revision_id, title: title || null },
                },
              );
              if (made) onMade(made);
            } catch (e) {
              setStale(!!whyRefused(e)?.stale);
              throw e;
            }
          });
        }}
      >
        <Input
          label="Its name"
          hint="Without one it keeps the name of this recipe."
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <Refused error={error} stale={stale} onReload={onReload} />
        <div className="flex flex-wrap justify-end gap-2">
          <Close>
            <Button>Cancel</Button>
          </Close>
          <Button type="submit" look="main" busy={busy && "Making it…"}>
            Make a variant
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Says that it is archived, with Undo. */
export const sayArchived = (undo: () => void) => say("Recipe archived", undo);
