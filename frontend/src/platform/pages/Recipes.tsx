import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import type { RecipeSummary, Reply } from "../api";
import { useMode } from "../mode";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { Empty, Failed, Loading } from "../parts/States";
import { say } from "../parts/Toast";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { RecipeLibrary, useSearch } from "../RecipeLibrary";
import { ImportCards } from "../recipes/ImportCards";
import { isLink, readPaste, typedLink } from "../recipes/links";
import { ArchivedRecipes, MoreRecipes, Tools } from "../recipes/OtherRecipes";
import {
  draftName,
  PasteRecipe,
  useTextDrafts,
  type Captured,
  type PanelFor,
} from "../recipes/PasteRecipe";
import { without } from "../recipes/pastes";
import { keepEqual, useImports } from "../recipes/useImports";
import { useSavedToast } from "../recipes/useSavedToast";
import { byTitle, type ShownRecipe } from "../recipes/words";
import { drawInPlace } from "../steadyPage";
import { useFocusLost } from "../useFocusLost";
import { usePanelRequest } from "../usePanelRequest";
import { useGo, usePageTitle } from "./address";
import { useLoad } from "./useLoad";
import { useVisit } from "./visit";

/** The browser puts the page somewhere too, and new cards settle, before this many frames are over. */
const PLACE_FRAMES = 3;

/** The recipes in the order of their titles. The ones from the last visit show until the new ones are in. */
function useRecipes(at: string, room: RefObject<HTMLElement | null>) {
  const { library } = useVisit();
  const [recipes, setRecipes] = useState(library.current.recipes);
  const shown = useRef(recipes);
  useEffect(() => {
    // Once it is on the page, so one that the page cannot show is not kept.
    library.current.recipes = recipes;
  }, [recipes, library]);
  const turn = useRef(0);
  const { state, error, again } = useLoad(
    async (read) => {
      const mine = ++turn.current;
      const reply = await read<Reply<"SummaryList">>("/recipe-summaries");
      if (!reply || mine !== turn.current) return null;
      const before = shown.current;
      const next = keepEqual(
        before,
        [...reply.recipes].sort(byTitle),
        (recipe: ShownRecipe) => recipe.id,
      );
      if (next !== before) {
        shown.current = next;
        drawInPlace(() => setRecipes(next), room.current);
      }
      return true;
    },
    // Pressing Recipes again looks again.
    { key: at },
  );
  return { recipes, state, error, again };
}

/**
 * Back finds the page where it was left. The browser knows only how far down that was, and the
 * cards above get their real height once someone sees them.
 */
function usePlace(at: string, ready: boolean) {
  const { library } = useVisit();
  const start = useRef({ back: useNavigationType() === "POP", ready });
  useLayoutEffect(() => {
    const { place } = library.current;
    const { back, ready } = start.current;
    let frame = 0;
    if (back && ready && place?.at === at) {
      let left = PLACE_FRAMES;
      const put = () => {
        const card = window.document.getElementById(place.id);
        if (!card) return;
        const { top } = card.getBoundingClientRect();
        window.scrollBy({ top: top - place.top, behavior: "instant" });
        if (left--) frame = requestAnimationFrame(put);
      };
      put();
    }
    return () => {
      cancelAnimationFrame(frame);
      const card = [
        ...window.document.querySelectorAll("li[id^='recipe-']"),
      ].find((each) => each.getBoundingClientRect().bottom > 0);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- It has to be the one of that moment.
      library.current.place = card
        ? { at, id: card.id, top: card.getBoundingClientRect().top }
        : null;
    };
  }, [at, library]);
}

export function Recipes() {
  usePageTitle("Recipes");
  useDeviceTheme();
  const go = useGo();
  const { key: at } = useLocation();
  const { archived, library, update } = useVisit();
  const { dev } = useMode();
  const { write } = usePanelRequest();
  const room = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(library.current.search);
  const [show, setShow] = useState(library.current.show);
  library.current.search = search;
  library.current.show = show;

  const { recipes, state, error, again } = useRecipes(at, room);
  usePlace(at, !!recipes);
  const imports = useImports({ at, room, onRecipes: () => void again() });
  const { put, keep, showPastes, look } = imports;

  // The list in full is asked for once someone looks at what else there is.
  const [more, setMore] = useState(false);
  const others = useLoad<RecipeSummary[]>(
    async (read) => {
      if (!more && !archived) return null;
      const reply = await read<{ recipes: RecipeSummary[] }>(
        "/recipes?include_archived=true",
      );
      return reply && [...reply.recipes].sort(byTitle);
    },
    { key: [at, more || archived].join(" ") },
  );

  const drafts = useTextDrafts();
  const { set: setDraft, refresh: refreshDrafts } = drafts;
  const [panel, setPanel] = useState<{ open: boolean; about: PanelFor }>({
    open: false,
    about: null,
  });
  const closePanel = () => setPanel(({ about }) => ({ open: false, about }));
  const openPanel = useCallback(
    (about: PanelFor, added = "") => {
      // What is in the panel already was not imported yet, so it stays.
      if (added)
        setDraft(draftName(about), ({ text }) => ({
          text: [text, added].filter(Boolean).join("\n\n"),
        }));
      setPanel({ open: true, about });
    },
    [setDraft],
  );
  const pasteText = useCallback(
    (about: PanelFor) => openPanel(about),
    [openPanel],
  );
  const sayHow = useSavedToast();
  useEffect(() => {
    const visit = library.current;
    const lookNow = () => {
      refreshDrafts();
      showPastes();
      void again();
      void look();
    };
    visit.look = lookNow;
    return () => {
      if (visit.look === lookNow) visit.look = null;
    };
  }, [library, refreshDrafts, showPastes, again, look]);

  function textSaved(made: Captured) {
    const { about } = panel;
    if (made.state === "approved") sayHow(made);
    if (about && "paste" in about) keep(without(about.paste));
    if (about && "link" in about)
      // The link failed and its text is in. If this fails too, its card stays.
      write(`/imports/links/${about.link}/dismiss`, "POST", {
        job_id: about.job,
      }).then(
        (gone) => (gone ? put(about.link, null) : library.current.look?.()),
        () => undefined,
      );
  }
  function textDone(made: Captured, more: boolean) {
    if (!more) closePanel();
    showPastes();
    if (made.state !== "approved") return go("/imports/" + made.id);
    void again();
  }

  const link = typedLink(search);
  function take(links: string[], left = 0) {
    setSearch("");
    imports.paste(links);
    if (left)
      say(
        `Only ${links.length} links go in at a time. ${left} of them ${left === 1 ? "was" : "were"} not imported.`,
      );
  }
  const correct = useCallback((url: string) => {
    setSearch(url);
    box.current?.focus();
  }, []);
  const words = isLink(search) ? "" : search;
  const matches = useSearch(words);

  return (
    <main data-ui>
      <Band title="Recipes" titleRef={title}>
        <form
          role="search"
          className="flex w-full flex-wrap gap-2 md:max-w-dialog md:justify-self-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (link) take([link]);
          }}
        >
          <Input
            ref={box}
            label="Search, or paste a recipe link"
            hideLabel
            type="search"
            enterKeyHint={link ? "go" : "search"}
            autoComplete="off"
            placeholder="Search, or paste a recipe link"
            className="grow basis-40"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onPaste={(e) => {
              const pasted = readPaste(e.clipboardData.getData("text"));
              if (pasted.kind === "search") return;
              e.preventDefault();
              if (pasted.kind === "links") take(pasted.links, pasted.left);
              else openPanel(null, pasted.text);
            }}
          />
          {link && <ImportPage onGone={() => box.current?.focus()} />}
        </form>
      </Band>
      <div className="mx-auto grid max-w-page gap-4 px-4 py-5 md:px-6">
        <RecipeLibrary
          recipes={recipes}
          search={words}
          show={show}
          onShow={setShow}
          actions={
            <>
              <Button onClick={() => go("/recipes/new")}>New recipe</Button>
              <MoreRecipes
                all={others}
                archived={archived}
                onArchived={(include) => update({ archived: include })}
                onOpen={setMore}
                onPaste={() => openPanel(null)}
              />
            </>
          }
        >
          <p role="status" className="sr-only">
            {imports.said}
          </p>
          {/* Without any height it takes up none of the gap either. */}
          <div ref={room} className="-mb-4" />
          <ImportCards
            imports={imports}
            title={title}
            onPasteText={pasteText}
            onCorrect={correct}
          />
          {!recipes && state === "loading" && (
            <Loading words="Loading your recipes…" />
          )}
          {error && (
            <Failed
              title="Your recipes could not load."
              onRetry={() => void again()}
            >
              <p>{error}</p>
            </Failed>
          )}
          {recipes && !recipes.length && (
            <Empty title="No recipes yet">
              <p>
                Paste a link to a recipe in the box above, or write one yourself
                with “New recipe”.
              </p>
            </Empty>
          )}
        </RecipeLibrary>
        {archived && <ArchivedRecipes all={others} matches={matches} />}
        {dev && <Tools />}
      </div>
      <PasteRecipe
        key={draftName(panel.about)}
        open={panel.open}
        about={panel.about}
        drafts={drafts}
        onClose={closePanel}
        onSaved={textSaved}
        onDone={textDone}
        returnTo={() => box.current}
      />
    </main>
  );
}

function ImportPage({ onGone }: { onGone: () => void }) {
  const button = useFocusLost<HTMLDivElement>(onGone);
  return (
    <div ref={button} className="grid">
      <Button look="main" type="submit">
        Import page
      </Button>
    </div>
  );
}
