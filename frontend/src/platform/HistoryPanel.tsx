import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Recipe, Reply } from "./api";
import { useLoad } from "./pages/useLoad";
import { Button, buttonLook } from "./parts/Button";
import { Card } from "./parts/Card";
import { Problem, Section } from "./parts/Section";
import { Failed, Loading } from "./parts/States";
import { Tag } from "./parts/Tag";
import { ChangeList } from "./recipe/ChangeList";
import { changesInWords } from "./recipe/changeWords";
import { CompareVersions } from "./recipe/CompareVersions";
import {
  ArchiveDialog,
  BringBackDialog,
  sayArchived,
  useUnarchive,
  VariantDialog,
  type Version,
} from "./recipe/Lifecycle";
import { Gone, RemoveForGood } from "./recipe/RemoveForGood";
import { savedOn } from "./recipe/savedOn";

type History = Omit<Reply<"RecipeHistory">, "revisions"> & {
  revisions: Version[];
};
/** How many versions show before someone asks for the others. */
const FIRST = 10;

/** A question about one version. It stays while its dialog fades away. */
type Asking = { what: "back" | "copy"; version: Version; open: boolean };

/**
 * The versions of a recipe and what else belongs to its past: comparing, its variants, the archive
 * and removing it for good. It stays when someone else saves the recipe, so what was chosen and
 * typed here is kept.
 */
export function HistoryPanel({
  recipe,
  reloadError = "",
  onReload,
  onChange,
  onBack,
  onVariant,
  onRemoved,
}: {
  recipe: Recipe;
  /** Why the recipe could not be read again. */
  reloadError?: string;
  /** Reads the recipe again, because someone changed it. */
  onReload: () => void;
  /** It was archived or unarchived here. */
  onChange: (recipe: Recipe) => void;
  /** An earlier version is the recipe again. */
  onBack: (recipe: Recipe, from: Version) => void;
  onVariant: (recipe: Recipe) => void;
  /** It is removed for good. `already` when somebody else did that. */
  onRemoved: (already: boolean) => void;
}) {
  const { state, data, error, again } = useLoad(
    (read) =>
      read<History>("/recipes/" + encodeURIComponent(recipe.id) + "/history"),
    { key: recipe.revision_id },
  );
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const list = useRef<HTMLUListElement>(null);
  if (state === "missing") return <Gone onOpen={() => onRemoved(true)} />;
  if (!data)
    return error ? (
      <Failed title="The history could not load." onRetry={() => void again()}>
        <p>{error}</p>
      </Failed>
    ) : (
      state === "loading" && <Loading words="Loading the history…" />
    );
  const { revisions, related } = data;
  const shown = all ? revisions : revisions.slice(0, FIRST);
  const rest = revisions.length - shown.length;
  const question = asking && {
    ...{ recipe, onReload, version: asking.version },
    onClose: () => setAsking({ ...asking, open: false }),
    returnTo: () => null,
  };
  return (
    <>
      {(reloadError || error) && (
        <div className="grid justify-items-start gap-2">
          <Problem>{reloadError || error}</Problem>
          <Button onClick={() => (reloadError ? onReload() : void again())}>
            Try again
          </Button>
        </div>
      )}
      <section aria-labelledby="versions" className="grid gap-3">
        <h2 id="versions" className="text-xl font-bold">
          Versions
        </h2>
        <ul ref={list} className="grid gap-3">
          {shown.map((version, i) => (
            <li key={version.id} tabIndex={-1}>
              <VersionCard
                version={version}
                before={revisions[i + 1]}
                newest={i === 0}
                archived={!!recipe.archived}
                onAsk={(what) => setAsking({ what, version, open: true })}
              />
            </li>
          ))}
        </ul>
        {rest > 0 && (
          <Button
            className="justify-self-start"
            onClick={() => {
              setAll(true);
              // The button goes, so the focus goes to the first one that it showed.
              requestAnimationFrame(() =>
                (list.current?.children[FIRST] as HTMLElement)?.focus(),
              );
            }}
          >
            Show {rest} earlier {rest === 1 ? "version" : "versions"}
          </Button>
        )}
      </section>
      <CompareVersions recipeId={recipe.id} versions={revisions} />
      <Related family={related.filter((each) => each.id !== recipe.id)} />
      <Archive recipe={recipe} onReload={onReload} onChange={onChange} />
      <RemoveForGood
        recipe={recipe}
        versions={revisions.length}
        related={related}
        onReload={onReload}
        onRemoved={onRemoved}
      />
      {question && (
        <>
          <BringBackDialog
            key={"back" + asking.version.id}
            {...question}
            open={asking.open && asking.what === "back"}
            onBack={(next) => onBack(next, asking.version)}
          />
          <VariantDialog
            key={"copy" + asking.version.id}
            {...question}
            open={asking.open && asking.what === "copy"}
            onMade={onVariant}
          />
        </>
      )}
    </>
  );
}

function VersionCard({
  version,
  before,
  newest,
  archived,
  onAsk,
}: {
  version: Version;
  /** The version that it changed. */
  before: Version | undefined;
  newest: boolean;
  archived: boolean;
  onAsk: (what: Asking["what"]) => void;
}) {
  const { number, actor, created_at, reason } = version;
  const why = `archived-${version.id}`;
  const button = (what: Asking["what"], words: string, name: string) => (
    <Button
      aria-label={name}
      disabled={archived}
      focusableWhenDisabled
      aria-describedby={archived ? why : undefined}
      onClick={() => onAsk(what)}
    >
      {words}
    </Button>
  );
  const changes =
    before &&
    changesInWords(version.summary, before.document, version.document);
  return (
    <Card className="grid gap-2 p-4">
      <h3 className="flex flex-wrap items-center gap-2 text-lg font-bold">
        Version {number}
        {newest && <Tag>The recipe now</Tag>}
      </h3>
      <p className="text-sm text-quiet">
        Saved by {actor} on {savedOn(created_at)}
      </p>
      {reason && <p className="font-semibold wrap-anywhere">{reason}</p>}
      {!changes ? (
        <p>The first version</p>
      ) : changes.length ? (
        <ChangeList changes={changes} />
      ) : (
        <p>Saved without a change</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!newest &&
          button("back", "Bring back", `Bring back version ${number}`)}
        {button(
          "copy",
          "Make a variant",
          `Make a variant from version ${number}`,
        )}
        {archived && (
          <span id={why} className="text-sm text-quiet">
            Unarchive the recipe first
          </span>
        )}
      </div>
    </Card>
  );
}

function Related({ family }: { family: Array<Reply<"RelatedRecipe">> }) {
  return (
    <Section title="Related recipes">
      {family.length ? (
        <ul className="grid gap-2">
          {family.map(({ id, title, archived }) => (
            <li key={id} className="flex flex-wrap items-center gap-2">
              <Link
                to={"/recipes/" + encodeURIComponent(id)}
                className={buttonLook({ look: "link" })}
              >
                {title}
              </Link>
              {archived && <Tag>Archived</Tag>}
            </li>
          ))}
        </ul>
      ) : (
        <p>It has no variants, and it is no variant of another recipe.</p>
      )}
    </Section>
  );
}

/** Archive and Unarchive, as in the “…” menu of the recipe. */
function Archive({
  recipe,
  onReload,
  onChange,
}: {
  recipe: Recipe;
  onReload: () => void;
  onChange: (recipe: Recipe) => void;
}) {
  const [open, setOpen] = useState(false);
  const { unarchive, busy, error } = useUnarchive(onChange, onReload);
  const button = useRef<HTMLButtonElement>(null);
  const words: ReactNode = recipe.archived
    ? "This recipe is in the archive. It is not in your recipes or new meals."
    : "An archived recipe leaves your recipes and new meals. It can come back at any time.";
  return (
    <Section title="Archive">
      <p>{words}</p>
      <Button
        ref={button}
        busy={busy && "Unarchiving…"}
        onClick={() =>
          recipe.archived ? void unarchive(recipe) : setOpen(true)
        }
      >
        {recipe.archived ? "Unarchive" : "Archive"}
      </Button>
      {recipe.archived && error && <Problem>{error}</Problem>}
      <ArchiveDialog
        recipe={recipe}
        open={open}
        onClose={() => setOpen(false)}
        onReload={onReload}
        returnTo={() => button.current}
        onArchived={(next) => {
          setOpen(false);
          onChange(next);
          sayArchived(() => void unarchive(next));
        }}
      />
    </Section>
  );
}
