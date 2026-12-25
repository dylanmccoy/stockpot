import { useEffect, useState, type ReactNode } from "react";
import type { Document, Recipe, Reply } from "../api";
import { Button } from "../parts/Button";
import { Close, Dialog } from "../parts/Dialog";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { say } from "../parts/Toast";
import { errorText, usePanelRequest, whyRefused } from "../usePanelRequest";
import { listed } from "./shoppingWords";

/** One version of a recipe, as its history lists it. */
export type Version = Reply<"ShownRevision"> & { document: Document };
type Question = {
  recipe: Recipe;
  open: boolean;
  onClose: () => void;
  /** Reads the recipe again, because someone changed it. */
  onReload: () => void;
  returnTo: () => HTMLElement | null;
};
type Dependencies = Reply<"RecipeDependencies">;

const archivePath = (recipe: Recipe, action: string) =>
  `/recipes/${encodeURIComponent(recipe.id)}/${action}`;

/**
 * Sends one change of a recipe. `problem` says why it did not work, and offers the latest recipe if
 * someone else changed it. The question about one `version` holds for any later recipe, so then the
 * page behind reads that by itself and one more press is enough. Opened again, it starts clean.
 */
function useChange(
  { recipe, open, onReload }: Pick<Question, "recipe" | "open" | "onReload">,
  version?: Version,
) {
  const { write, run, busy, error, setError } = usePanelRequest();
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (open) setError("");
  }, [open, setError]);
  const send = (
    action: string,
    fields: object,
    onDone: (recipe: Recipe) => void,
  ) =>
    run(async () => {
      setStale(false);
      try {
        const next = await write<Recipe>(archivePath(recipe, action), "POST", {
          base_revision: recipe.revision_id,
          ...fields,
        });
        if (next) onDone(next);
      } catch (e) {
        const why = whyRefused(e);
        setStale(!!why?.stale);
        if (version && (why?.stale || why?.code === "recipe_archived"))
          onReload();
        if (why) throw e;
        throw new Error(
          "The server gave no answer, so it may be done. Press again to find out.",
        );
      }
    });
  let problem: ReactNode = error && <Problem>{error}</Problem>;
  if (error && stale)
    problem = version ? (
      <Problem>
        Someone changed this recipe meanwhile, so nothing was done. Press again
        to go on with version {version.number}.
      </Problem>
    ) : (
      <div className="grid justify-items-start gap-2">
        <Problem>{error}</Problem>
        <Button onClick={onReload}>Load the latest recipe</Button>
      </div>
    );
  return { send, busy, error, setError, problem };
}

/**
 * Takes a recipe back out of the archive. `run` keeps the reason if that did not work. If someone
 * changed it meanwhile, the page reads that, and one more press is enough.
 */
export function useUnarchive(
  onChange: (recipe: Recipe) => void,
  onReload: () => void,
) {
  const { write, run, busy, error } = usePanelRequest();
  return {
    busy,
    error,
    unarchive: (recipe: Recipe) =>
      run(async () => {
        try {
          const next = await write<Recipe>(
            archivePath(recipe, "unarchive"),
            "POST",
            { base_revision: recipe.revision_id },
          );
          if (next) onChange(next);
        } catch (e) {
          if (!whyRefused(e)?.stale) throw e;
          onReload();
          throw new Error(
            "Someone changed this recipe meanwhile, so nothing was done. Press again to unarchive it.",
          );
        }
      }),
  };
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
  const { read } = usePanelRequest();
  const change = useChange({ recipe, open, onReload });
  const { busy, error, setError } = change;
  const [uses, setUses] = useState<Dependencies | null>(null);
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
            onClick={() => void change.send("archive", {}, onArchived)}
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
      {change.problem}
    </Dialog>
  );
}

/** Says why the main button of a question cannot be pressed. */
const ARCHIVED = "Unarchive the recipe first.";

/** Makes a copy that has its own history, and opens it. */
export function VariantDialog({
  recipe,
  version,
  open,
  onClose,
  onReload,
  returnTo,
  onMade,
}: Question & {
  /** What to copy, if not the recipe as it is now. It also asks why. */
  version?: Version;
  onMade: (recipe: Recipe) => void;
}) {
  const { send, busy, problem } = useChange(
    { recipe, open, onReload },
    version,
  );
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const off = !!version && !!recipe.archived;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={
        version
          ? `Make a variant from version ${version.number}`
          : "Make a variant"
      }
      description={`A copy of “${(version ?? recipe).document.title}” that you can change on its own. This recipe stays as it is.`}
      returnTo={returnTo}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const from = version?.id ?? recipe.revision_id;
          void send(
            "variants",
            {
              ...{ reason: reason || null, revision_id: from },
              ...{ title: title || null },
            },
            onMade,
          );
        }}
      >
        <Input
          label="Its name"
          hint="Without one it keeps its name, with “(variant)” after it."
          maxLength={300}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        {version && <Why value={reason} onEdit={setReason} />}
        {off ? <Problem>{ARCHIVED}</Problem> : problem}
        <div className="flex flex-wrap justify-end gap-2">
          <Close>
            <Button>Cancel</Button>
          </Close>
          <Button
            type="submit"
            look="main"
            disabled={off}
            busy={busy && "Making it…"}
          >
            Make a variant
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const Why = ({
  value,
  onEdit,
}: {
  value: string;
  onEdit: (value: string) => void;
}) => (
  <Input
    label="Why (optional)"
    hint="The history shows it."
    maxLength={500}
    value={value}
    onChange={(event) => onEdit(event.target.value)}
  />
);

/** Makes an earlier version the recipe again, as a new version. */
export function BringBackDialog({
  recipe,
  version,
  open,
  onClose,
  onReload,
  returnTo,
  onBack,
}: Question & { version: Version; onBack: (recipe: Recipe) => void }) {
  const { send, busy, problem } = useChange(
    { recipe, open, onReload },
    version,
  );
  const [reason, setReason] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={`Bring back version ${version.number}?`}
      description={`The recipe becomes what it was in version ${version.number}. That is saved as a new version, so every other version stays.`}
      returnTo={returnTo}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void send(
            "restore",
            { revision_id: version.id, reason: reason || null },
            onBack,
          );
        }}
      >
        <Why value={reason} onEdit={setReason} />
        {recipe.archived ? <Problem>{ARCHIVED}</Problem> : problem}
        <div className="flex flex-wrap justify-end gap-2">
          <Close>
            <Button>Cancel</Button>
          </Close>
          <Button
            type="submit"
            look="main"
            disabled={!!recipe.archived}
            busy={busy && "Bringing it back…"}
          >
            Bring back
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Says that it is archived, with Undo. */
export const sayArchived = (undo: () => void) => say("Recipe archived", undo);
