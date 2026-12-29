import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import type { Reply } from "../api";
import { sameValue } from "../draftMerge";
import { useMode } from "../mode";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { Failed, Loading } from "../parts/States";
import { say } from "../parts/Toast";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { RecipeLibrary, useSearch } from "../RecipeLibrary";
import { ImportCards } from "../recipes/ImportCards";
import { isLink, readPaste, typedLink } from "../recipes/links";
import {
  ArchivedRecipes,
  MoreRecipes,
  NoRecipes,
  Tools,
  type ListedRecipe,
} from "../recipes/OtherRecipes";
import {
  draftName,
  PasteRecipe,
  useTextDrafts,
  type Captured,
  type PanelFor,
} from "../recipes/PasteRecipe";
import { without } from "../recipes/pastes";
import { keepEqual, useImports } from "../recipes/useImports";
import { useSavedToast } from "../recipes/SavedToast";
import { useUses } from "../recipes/useUses";
import { useWords } from "../recipes/useWords";
import { PartlyRead, useSteadyLoad } from "../recipes/useSteadyLoad";
import { byTitle, type CardRecipe, type ImportLink } from "../recipes/words";
import { changedIn, hasAll, usePickedTags } from "../tags/usePickedTags";
import type { TagChange } from "../tags/usePickedTags";
import { useFocusLost } from "../useFocusLost";
import { countAsUsed, focusInView } from "../steadyPage";
import { usePanelRequest } from "../usePanelRequest";
import { useGo, usePageTitle } from "./address";
import { useVisit } from "./visit";

/** The browser puts the page somewhere too, and new cards settle, before this many frames are over. */
const PLACE_FRAMES = 3;

/**
 * The list as a reply gives it, in the order of the titles. A card keeps what is known of the food
 * of the same revision, and its drawing if that is the same, because making one takes long.
 */
function inOrder(before: CardRecipe[] | null, reply: CardRecipe[]) {
  const known = new Map(before?.map((recipe) => [recipe.id, recipe]));
  const recipes = reply.map((recipe): CardRecipe => {
    const old = known.get(recipe.id);
    if (!old) return recipe;
    const drawing = sameValue(old.drawing, recipe.drawing)
      ? old.drawing
      : recipe.drawing;
    return !recipe.status &&
      old.status &&
      old.revision_id === recipe.revision_id
      ? { ...old, ...recipe, status: old.status, drawing }
      : { ...recipe, drawing };
  });
  return keepEqual(before, recipes.sort(byTitle), ({ id }) => id);
}

/** A check that failed says nothing of the food now, so no older line may stand for it. */
const unchecked = (recipes: CardRecipe[]) =>
  recipes.map((recipe): CardRecipe => ({ ...recipe, status: undefined }));

/** Whether a later reply has a recipe, or a newer one, that the cards did not have. */
function hasNew(cards: CardRecipe[] | null, reply: CardRecipe[]) {
  const known = new Map(cards?.map((card) => [card.id, card.revision_id]));
  return (
    !cards || reply.some((each) => known.get(each.id) !== each.revision_id)
  );
}

/**
 * The recipes in the order of their titles. The ones from the last visit show until the new ones are in.
 * Their cards come first and what each lacks after that. That second reply has the cards as well, so
 * the page never joins two states of the household. `onRead` is told once the cards are in, and
 * again if the second reply has more.
 */
function useRecipes(
  at: string,
  room: RefObject<HTMLElement | null>,
  onRead: () => void,
) {
  const { library } = useVisit();
  const stockOnly = useRef(false);
  const loaded = useSteadyLoad<CardRecipe[]>(
    async (read, before, show) => {
      let cards = stockOnly.current ? before : null;
      stockOnly.current = false;
      if (!cards)
        try {
          const reply = await read<Reply<"CardList">>("/recipe-cards");
          if (!reply) return null;
          cards = inOrder(before, reply.recipes);
          show(cards);
          onRead();
        } catch {
          // The next reply has all of it, and says why if it fails too.
        }
      try {
        const reply = await read<Reply<"SummaryList">>("/recipe-summaries");
        if (reply && hasNew(cards, reply.recipes)) onRead();
        return reply && inOrder(cards ?? before, reply.recipes);
      } catch (e) {
        if (!cards) onRead();
        if (cards) throw new PartlyRead(unchecked(cards), e);
        throw before ? new PartlyRead(unchecked(before), e, false) : e;
      }
    },
    // Pressing Recipes again looks again.
    { key: at, room, initial: library.current.recipes },
  );
  const { data: recipes, partly, retry: readAgain } = loaded;
  const retry = () => {
    stockOnly.current = partly;
    void readAgain();
  };
  useEffect(() => {
    // Once it is on the page, so one that the page cannot show is not kept.
    library.current.recipes = recipes;
  }, [recipes, library]);
  return { ...loaded, recipes, retry };
}

/**
 * Recipes and links are read apart, so a link can say that a recipe is saved before the list has
 * it. Then the list is read again, once for each, because an archived recipe is never in it.
 */
function useSavedRecipes(
  recipes: CardRecipe[] | null,
  links: ImportLink[] | null,
  again: () => void,
) {
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!recipes || !links) return;
    const known = new Set([...recipes.map(({ id }) => id), ...asked.current]);
    const lacking = links.flatMap(({ stage, recipe_id }) =>
      stage === "saved" && recipe_id && !known.has(recipe_id)
        ? [recipe_id]
        : [],
    );
    for (const id of lacking) asked.current.add(id);
    if (lacking.length) again();
  }, [recipes, links, again]);
}

/**
 * Back finds the page where it was left. The browser knows only how far down that was, and the
 * cards above get their real height once someone sees them. It returns the recipe to go to.
 */
function usePlace(at: string, ready: boolean) {
  const { library } = useVisit();
  const back = useNavigationType() === "POP";
  const [first] = useState(() => {
    const { place } = library.current;
    return back && ready && place?.at === at ? place : null;
  });
  useLayoutEffect(() => {
    let frame = 0;
    if (first?.at === at) {
      let left = PLACE_FRAMES;
      const put = () => {
        const card = window.document.getElementById(first.id);
        if (!card) return;
        countAsUsed(card);
        const { top } = card.getBoundingClientRect();
        window.scrollBy({ top: top - first.top, behavior: "instant" });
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
  }, [at, library, first]);
  return first?.id.replace("recipe-", "");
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

  const clearTags = useRef(() => {});
  const uses = useUses(room, () => {
    setSearch("");
    setShow("");
    clearTags.current();
  });
  const link = typedLink(search);
  const typed = useWords(link || isLink(search) ? "" : search, room);
  const { listRead: foodsAgain } = uses;
  const { listRead: wordsAgain } = typed;
  const listRead = useCallback(() => {
    foodsAgain();
    wordsAgain();
  }, [foodsAgain, wordsAgain]);
  const { recipes, problem, partly, again, retry, change } = useRecipes(
    at,
    room,
    listRead,
  );
  const tags = usePickedTags(recipes);
  clearTags.current = tags.clear;
  const first = usePlace(at, !!recipes);
  const imports = useImports({ at, room, onRecipes: again });
  const { put, keep, showPastes, look } = imports;
  const { refresh: refreshTags } = tags;
  useSavedRecipes(recipes, imports.links, again);

  // The list in full is asked for once someone looks at what else there is.
  const [more, setMore] = useState(false);
  const none = recipes?.length === 0;
  const filtered = !!uses.picked.length || !!tags.picked.length;
  /** Whether only an archived recipe can have the picked tags. */
  const onlyThere =
    !!recipes &&
    !!tags.picked.length &&
    !recipes.some(
      (each) =>
        hasAll(each, tags.picked) && (uses.recipes?.has(each.id) ?? true),
    );
  const wanted = more || archived || none || onlyThere;
  const others = useSteadyLoad<ListedRecipe[]>(
    async (read) => {
      if (!wanted) return null;
      const reply = await read<Reply<"RecipeList">>(
        "/recipes?include_archived=true",
      );
      return reply && [...reply.recipes].sort(byTitle);
    },
    { key: [at, wanted].join(" "), room },
  );

  const fits = useCallback(
    (recipe: ListedRecipe) =>
      hasAll(recipe, tags.picked) && (uses.recipes?.has(recipe.id) ?? true),
    [tags.picked, uses.recipes],
  );
  /** A tag that was changed here shows at once. Then all is read again. */
  function tagChanged(made: TagChange) {
    tags.changed(made);
    change((recipes) => changedIn(recipes, made));
    others.change((recipes) => changedIn(recipes, made));
    void others.again();
    // Another visit of this page can be on screen by now.
    if (library.current.look) library.current.look();
    else library.current.recipes = null;
  }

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
      refreshTags();
      void again();
      void look();
    };
    visit.look = lookNow;
    return () => {
      if (visit.look === lookNow) visit.look = null;
    };
  }, [library, refreshDrafts, showPastes, refreshTags, again, look]);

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
  const matches = useSearch(typed.words);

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
          {link && <ImportPage onGone={() => focusInView(box.current)} />}
        </form>
      </Band>
      <div className="mx-auto grid max-w-page gap-4 px-4 py-5 md:px-6">
        <RecipeLibrary
          recipes={recipes}
          checking={!problem}
          failed={partly}
          typed={typed}
          uses={uses}
          tags={{
            ...tags,
            onChanged: tagChanged,
            archived:
              others.data?.some((each) => each.archived && fits(each)) ?? null,
          }}
          show={show}
          onShow={setShow}
          first={first}
          room={room}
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
          <ImportCards
            imports={imports}
            title={title}
            onPasteText={pasteText}
            onCorrect={correct}
          />
          {!recipes && !problem && !uses.picked.length && (
            <Loading words="Loading your recipes…" />
          )}
          {problem && (
            <Failed
              title={
                partly
                  ? "Your stock could not be checked."
                  : "Your recipes could not load."
              }
              quiet={partly}
              onRetry={retry}
            >
              <p>{problem}</p>
            </Failed>
          )}
          {none && !filtered && (
            <NoRecipes
              others={others}
              archived={archived}
              onArchived={() => {
                update({ archived: true });
                // The button goes.
                title.current?.focus();
              }}
            />
          )}
        </RecipeLibrary>
        {archived && (
          <ArchivedRecipes
            all={others}
            byTitle={!!typed.words}
            matches={
              uses.picked.length && !uses.recipes
                ? null
                : (recipe) => matches(recipe.title) && fits(recipe)
            }
          />
        )}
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
