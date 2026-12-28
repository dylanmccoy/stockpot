import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { Reply } from "../api";
import { useGo } from "../pages/address";
import { Button } from "../parts/Button";
import { Checkbox } from "../parts/Checkbox";
import { More } from "../parts/More";
import { Section } from "../parts/Section";
import { Empty, Failed, Loading } from "../parts/States";
import type { SteadyLoad } from "./useSteadyLoad";

export type ListedRecipe = Reply<"ListedRecipe">;
/** Every recipe of the household, also the archived ones, in the order of their titles. */
type All = SteadyLoad<ListedRecipe[]>;

/** Recipes that were made from one another, by the name of their family. */
function familiesOf(recipes: ListedRecipe[]) {
  const families = new Map<string, ListedRecipe[]>();
  for (const recipe of recipes)
    families.set(recipe.family_id, [
      ...(families.get(recipe.family_id) ?? []),
      recipe,
    ]);
  return [...families.values()].filter(
    (family) => family.length > 1 || family[0].source_revision_id,
  );
}

function RecipeLinks({ recipes }: { recipes: ListedRecipe[] }) {
  return (
    <ul className="grid justify-items-start">
      {recipes.map(({ id, title, archived }) => (
        <li key={id}>
          <Link
            to={"/recipes/" + id}
            className="flex min-h-11 items-center wrap-anywhere underline underline-offset-4"
          >
            {title}
            {archived && " (archived)"}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function State({ all }: { all: All }) {
  if (!all.data && !all.problem) return <Loading words="Loading the others…" />;
  return (
    all.problem && (
      <Failed
        title="Archived recipes and families could not load."
        onRetry={all.retry}
      >
        <p>{all.problem}</p>
      </Failed>
    )
  );
}

/** The other ways to a recipe, for when it is not among the cards. */
export function MoreRecipes({
  all,
  archived,
  onArchived,
  onOpen,
  onPaste,
}: {
  all: All;
  archived: boolean;
  onArchived: (archived: boolean) => void;
  onOpen: (open: boolean) => void;
  onPaste: () => void;
}) {
  const go = useGo();
  const [open, setOpen] = useState(false);
  const families = useMemo(
    () =>
      familiesOf(
        (all.data ?? []).filter((recipe) => archived || !recipe.archived),
      ),
    [all.data, archived],
  );
  return (
    <More
      title="More"
      className="open:w-full"
      onToggle={(e) => {
        // Not from a part of it that opens too.
        if (e.target !== e.currentTarget) return;
        setOpen(e.currentTarget.open);
        onOpen(e.currentTarget.open);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onPaste}>Paste or upload a recipe</Button>
        <Button onClick={() => go("/images")}>Recipe from an image</Button>
        <Button onClick={() => go("/foods")}>Food catalog</Button>
      </div>
      <Checkbox
        checked={archived}
        onChange={(e) => onArchived(e.target.checked)}
      >
        Show archived recipes
      </Checkbox>
      {open && <State all={all} />}
      {families.map((family) => (
        <section key={family[0].family_id}>
          <h2 className="font-bold">{family[0].family_title} family</h2>
          <RecipeLinks recipes={family} />
        </section>
      ))}
    </More>
  );
}

/**
 * Below the cards. The picked foods apply here too, and the search to the titles only. The chips do
 * not.
 */
export function ArchivedRecipes({
  all,
  byTitle,
  matches,
}: {
  all: All;
  /** Whether a search leaves some out. */
  byTitle: boolean;
  /** Null while nobody knows. */
  matches: ((recipe: ListedRecipe) => boolean) | null;
}) {
  const archived = all.data?.filter((recipe) => recipe.archived);
  const found = matches && archived?.filter(matches);
  return (
    <Section title="Archived recipes">
      <State all={all} />
      {archived && !archived.length && <p>No recipe is archived.</p>}
      {!!archived?.length && found?.length === 0 && (
        <p>
          {byTitle
            ? "No archived recipe matches. Only their titles are searched."
            : "No archived recipe matches."}
        </p>
      )}
      {!!found?.length && <RecipeLinks recipes={found} />}
    </Section>
  );
}

/** In place of the cards. The list leaves archived recipes out, so without cards there can be some. */
export function NoRecipes({
  others,
  archived,
  onArchived,
}: {
  others: All;
  archived: boolean;
  onArchived: () => void;
}) {
  const { data, problem } = others;
  if (!data && !problem) return <Loading words="Loading your recipes…" />;
  const how =
    "Paste a link to a recipe in the box above, or write one yourself with “New recipe”.";
  if (data && !data.some((recipe) => recipe.archived))
    return (
      <Empty title="No recipes yet">
        <p>{how}</p>
      </Empty>
    );
  return (
    <Empty title="No recipes to show">
      {!data ? (
        <>
          <p>Whether some are archived could not be loaded. {how}</p>
          <Button onClick={others.retry}>Try again</Button>
        </>
      ) : archived ? (
        <p>All of your recipes are archived. They are listed below.</p>
      ) : (
        <>
          <p>Archived recipes are hidden.</p>
          <Button onClick={onArchived}>Show archived recipes</Button>
        </>
      )}
    </Empty>
  );
}

/** What only dev mode has. It is the last on the page, so a mode that comes late moves nothing. */
export function Tools() {
  const go = useGo();
  return (
    <Section title="Tools">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => go("/imports")}>Import recipe</Button>
        <Button onClick={() => go("/evaluations")}>Evaluation runs</Button>
      </div>
      <More title="⋯ Advanced import">
        <Button onClick={() => go("/recipes/import-text")}>
          Import YAML / JSON
        </Button>
      </More>
    </Section>
  );
}
