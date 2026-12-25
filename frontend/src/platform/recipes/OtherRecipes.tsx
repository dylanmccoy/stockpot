import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { RecipeSummary } from "../api";
import { useGo } from "../pages/address";
import type { useLoad } from "../pages/useLoad";
import { Button } from "../parts/Button";
import { Checkbox } from "../parts/Checkbox";
import { More } from "../parts/More";
import { Section } from "../parts/Section";
import { Failed, Loading } from "../parts/States";

/** Every recipe of the household, also the archived ones, in the order of their titles. */
type All = ReturnType<typeof useLoad<RecipeSummary[]>>;

/** Recipes that were made from one another, by the name of their family. */
function familiesOf(recipes: RecipeSummary[]) {
  const families = new Map<string, RecipeSummary[]>();
  for (const recipe of recipes)
    families.set(recipe.family_id, [
      ...(families.get(recipe.family_id) ?? []),
      recipe,
    ]);
  return [...families.values()].filter(
    (family) => family.length > 1 || family[0].source_revision_id,
  );
}

function RecipeLinks({ recipes }: { recipes: RecipeSummary[] }) {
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
  if (all.state === "loading") return <Loading words="Loading the others…" />;
  return (
    all.error && (
      <Failed
        title="Archived recipes and families could not load."
        onRetry={() => void all.again()}
      >
        <p>{all.error}</p>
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

/** Below the cards. The search applies here too, and the chips do not. */
export function ArchivedRecipes({
  all,
  matches,
}: {
  all: All;
  matches: (title: string) => boolean;
}) {
  const archived = all.data?.filter((recipe) => recipe.archived);
  const found = archived?.filter((recipe) => matches(recipe.title));
  return (
    <Section title="Archived recipes">
      <State all={all} />
      {archived && !archived.length && <p>No recipe is archived.</p>}
      {!!archived?.length && !found?.length && (
        <p>No archived recipe matches.</p>
      )}
      {!!found?.length && <RecipeLinks recipes={found} />}
    </Section>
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
