import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Document, Recipe } from "./api";
import { CookNotice } from "./cooking/CookNotice";
import { CookPanel } from "./cooking/CookPanel";
import { useCookHere, type CookHere } from "./cooking/useCookHere";
import { useCookPresses } from "./cooking/useCookPresses";
import { DiagramLine } from "./diagramCheck/DiagramLine";
import { MakeDiagram } from "./diagramCheck/MakeDiagram";
import { useDiagramDrafts } from "./diagramCheck/useDiagramDrafts";
import type { InterchangeFormat } from "./InterchangePanel";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Problem } from "./parts/Section";
import { TabList, TabPanel, Tabs } from "./parts/Tabs";
import { Ingredients } from "./recipe/Ingredients";
import {
  ArchiveDialog,
  sayArchived,
  useUnarchive,
  VariantDialog,
} from "./recipe/Lifecycle";
import { LinkedRecipes } from "./recipe/LinkedRecipes";
import { useSettling } from "./recipe/line/useSettling";
import { marksOf, reasonsOf } from "./recipe/marks";
import { PageBand, type SavedPicture } from "./recipe/PageBand";
import { ChangePicture } from "./recipe/picture/ChangePicture";
import { ChangeWhatIUse } from "./recipe/plan/ChangeWhatIUse";
import { useChoices } from "./recipe/plan/useChoices";
import { RecipeDiagram, useDiagram } from "./recipe/RecipeDiagram";
import { RecipeMenu } from "./recipe/RecipeMenu";
import { RecipeTools, toolPlace, type ToolName } from "./recipe/RecipeTools";
import { Steps } from "./recipe/Steps";
import { Strip } from "./recipe/Strip";
import { useAmounts } from "./recipe/useAmounts";
import { useShopping } from "./recipe/useShopping";
import { useRecipeView } from "./recipe/useRecipeView";
import { FORMAT_LABEL } from "./RecipeProse";
import {
  focusInView,
  OpeningContext,
  useOpening,
  usePastLimit,
} from "./steadyPage";
import { TagsOfRecipe } from "./tags/TagsOfRecipe";
import type { RecipeTag } from "./tags/tags";
import { useDiagramLayout } from "./useDiagramLayout";

export type EditRequest = {
  draft?: Document;
  reason?: string;
  /** Ingredient position to focus. */ focus?: number;
};

type Props = {
  recipe: Recipe;
  /** Something above the page is still on its way, so its controls wait too. */
  waiting?: boolean;
  /** Kitchen view hides everything but reading. The tools stay mounted. */
  kitchen: boolean;
  onKitchen: () => void;
  /** The settings of kitchen view are still on their way, and opening it would move the page. */
  kitchenLater?: boolean;
  /** Opens the form that records a cook. */
  onFinish: (id: string) => void;
  onChange: (recipe: Recipe) => void;
  /** What the recipe has now. Its document stays the same. */
  onTags: (tags: RecipeTag[]) => void;
  onReload: () => void;
  onOpen: (recipeId: string) => void;
  onEdit: (request?: EditRequest) => void;
  /** Opens the conversion, or its prompt exchange. */
  onConvert: (prompt: boolean) => void;
  /** Opens a suggested diagram, to check it. */
  onCheckDiagram: (draft: string) => void;
  /** Opens on the diagram, because it was just accepted. */
  onDiagram?: boolean;
  onPastCooks: () => void;
  onHistory: () => void;
  onInterchange: (mode: "edit" | "export", format: InterchangeFormat) => void;
  onImport: (importId: string) => void;
  onImage: (imageId: string) => void;
};

/** The recipe reads at once. Its controls follow when nothing above them can still move them. */
export function RecipePage({ waiting = false, ...props }: Props) {
  const { opening, begin } = useOpening();
  const here = useCookHere(props.recipe, props.onReload);
  const { waiting: asking } = here;
  // Counted like any other read, so that the amounts for a cook found on arrival are in time too.
  useEffect(() => (asking ? begin() : undefined), [asking, begin]);
  return (
    <OpeningContext.Provider value={begin}>
      <Page
        {...props}
        here={here}
        opening={opening || waiting || here.waiting}
      />
    </OpeningContext.Provider>
  );
}

/**
 * The page is only the order of its parts, in the folder `recipe`. They share the amounts for the
 * servings on it (`useAmounts`) and whether it shows the recipe or its diagram (`useRecipeView`).
 */
function Page({
  opening,
  here,
  recipe,
  kitchen,
  onKitchen,
  kitchenLater = false,
  onFinish,
  onChange,
  onTags,
  onReload,
  onOpen,
  onEdit,
  onConvert,
  onCheckDiagram,
  onDiagram = false,
  onPastCooks,
  onHistory,
  onInterchange,
  onImport,
  onImage,
}: Omit<Props, "waiting"> & { opening: boolean; here: CookHere }) {
  const { document: doc } = recipe;
  const archived = !!recipe.archived;
  const choices = useChoices(recipe, onReload);
  const amounts = useAmounts({
    ...{ recipe, choices, cooking: here.view, cookId: here.cook?.id },
    ...{ opening, onReload },
  });
  const { shown } = amounts;
  // Kept here, so that kitchen view does not forget what the last press did.
  const shopping = useShopping(
    recipe,
    amounts.asked,
    amounts.plan,
    shown.summary,
  );
  const view = useRecipeView(recipe.id);
  // Until the page has opened it reads as text, because the diagram still changes.
  const drawn =
    !opening && view.shown === "engineering" && !!doc.engineering?.complete;
  const [tab, setTab] = useState<"diagram" | null>(
    onDiagram ? "diagram" : null,
  );
  const diagramShown =
    drawn || (tab !== null && (!doc.engineering?.complete || onDiagram));
  const diagram = useDiagram(recipe, diagramShown);
  const arrangement = useDiagramLayout(recipe);
  const drafts = useDiagramDrafts(recipe, onReload);
  /** Nobody works on the diagram of a recipe that is put away or on the stove. */
  const noChecking = archived || kitchen || !!here.cook;
  const ready = drafts.ready?.id ?? null;
  /** The draft whose line has its place. One that comes late waits for a press on a tab. */
  const [placed, setPlaced] = useState<string | null>(null);
  const late = usePastLimit(true);
  const nothingRead = diagramShown && !doc.engineering?.complete;
  if (ready && ready !== placed && (!late || nothingRead)) setPlaced(ready);
  const marks = useMemo(() => marksOf(shown.summary), [shown.summary]);
  const reasons = useMemo(() => reasonsOf(shown.summary), [shown.summary]);
  const settling = useSettling(async () => {
    const plan = await choices.load().catch(() => null);
    // The amounts follow a plan of this revision that was read again by themselves, but not while it cooks.
    if (plan?.revision_id !== recipe.revision_id || here.cook) amounts.reread();
  });

  const menuButton = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState<ToolName[]>([]);
  const [tool, setTool] = useState<{ name: ToolName } | null>(null);
  const [asking, setAsking] = useState<
    "variant" | "archive" | "picture" | null
  >(null);
  const [picture, setPicture] = useState<SavedPicture | null>(null);
  const openTool = (name: ToolName) => {
    setOpened((all) => (all.includes(name) ? all : [...all, name]));
    setTool({ name });
  };
  useEffect(() => {
    if (!tool) return;
    const place = toolPlace(tool.name);
    place?.focus({ preventScroll: true });
    place?.scrollIntoView?.({ block: "start" });
  }, [tool]);
  const wasKitchen = useRef(kitchen);
  useEffect(() => {
    // The control that opened or closed kitchen view may be gone, so the focus goes to the other.
    if (
      wasKitchen.current !== kitchen &&
      !document.activeElement?.closest("button")
    )
      (kitchen
        ? document.querySelector<HTMLElement>("[data-kitchen-bar] button")
        : menuButton.current
      )?.focus();
    wasKitchen.current = kitchen;
  }, [kitchen]);

  const unarchive = useUnarchive(onChange, onReload);
  const toMenu = () => menuButton.current;
  const question = { recipe, onReload, returnTo: toMenu };
  const edit = () => onEdit();
  const cook = useCookPresses({
    ...{ recipe, here, amounts, saved: choices.saved },
    onOld: (changed) =>
      changed === "recipe"
        ? onReload()
        : void choices.load().catch(() => undefined),
  });

  const noteInList =
    !diagramShown && doc.steps.some(({ id }) => id === cook.note?.step);
  /** Tells a new strip that the focus was in the one whose place it takes. */
  const stripFocus = useRef(false);
  useLayoutEffect(() => {
    stripFocus.current = false;
  });
  const strip = !kitchen && (
    <Strip
      key={here.cook ? "below" : "above"}
      recipe={recipe}
      amounts={amounts}
      shopping={shopping}
      focus={stripFocus}
    />
  );

  return (
    <article className={opening ? "controls-later" : undefined}>
      <Tabs
        value={diagramShown ? "diagram" : "recipe"}
        onValueChange={(next) => {
          setTab(next === "diagram" ? next : null);
          setPlaced(ready);
          view.show(next === "diagram" ? "engineering" : "traditional");
        }}
      >
        <PageBand
          recipe={recipe}
          amounts={amounts}
          opening={opening}
          kitchen={kitchen}
          saved={picture}
          menu={
            <RecipeMenu
              recipe={recipe}
              buttonRef={menuButton}
              onEdit={edit}
              onKitchen={onKitchen}
              kitchenLater={kitchenLater}
              onTool={openTool}
              onPastCooks={onPastCooks}
              onHistory={onHistory}
              onPicture={() => setAsking("picture")}
              onVariant={() => setAsking("variant")}
              onArchive={() => setAsking("archive")}
              onUnarchive={() => void unarchive.unarchive(recipe)}
              onConvert={onConvert}
              onInterchange={onInterchange}
            />
          }
          views={
            <TabList
              label="Show"
              tabs={[
                { value: "recipe", name: FORMAT_LABEL.traditional },
                { value: "diagram", name: FORMAT_LABEL.engineering },
              ]}
            />
          }
          cook={cook.state}
          unsaved={choices.unsaved}
          onCook={cook.start}
          onFinish={() => here.cook && onFinish(here.cook.id)}
        />
        <div className="mx-auto grid max-w-page gap-6 px-4 py-5 md:px-6">
          <TagsOfRecipe
            recipe={recipe}
            hidden={kitchen}
            onTags={onTags}
            onReload={onReload}
          />
          {opening && (
            <p role="status" className="text-quiet">
              Loading your saved view, cooking plan and linked recipes. The
              buttons appear when they are in.
            </p>
          )}
          <CookNotice
            recipe={recipe}
            here={here}
            note={noteInList ? null : cook.note}
          />
          {cook.cook && (
            <CookPanel
              cook={cook.cook}
              recipeId={recipe.id}
              pinned={here.pinned}
              written={here.document}
              onTimer={cook.startTimer}
              onKitchen={kitchen ? null : onKitchen}
            />
          )}
          {archived && !kitchen && (
            <Card
              tone="notice"
              className="flex flex-wrap items-center gap-3 px-4 py-3"
            >
              <div className="flex-1">
                <p className="font-bold">This recipe is archived</p>
                <p className="text-sm text-quiet">
                  Unarchive the recipe first to cook it, change it or its tags,
                  or add to Shopping.
                </p>
                {unarchive.error && <Problem>{unarchive.error}</Problem>}
              </div>
              <Button
                busy={unarchive.busy && "Unarchiving…"}
                onClick={() => void unarchive.unarchive(recipe)}
              >
                Unarchive
              </Button>
            </Card>
          )}
          {shown.note && (
            <p>
              <b className="font-bold">Last time</b> “{shown.note}”
            </p>
          )}
          {!here.cook && strip}
          {!noChecking && drafts.ready && ready === placed && (
            <DiagramLine ready={drafts.ready} onCheck={onCheckDiagram} />
          )}
          {/* Both hold controls, so Tab does not stop at the panel itself. */}
          <TabPanel value="recipe" tabIndex={-1}>
            <div className="grid gap-8">
              <div className="grid gap-6 md:grid-cols-5 md:gap-12">
                <div className="md:col-span-2">
                  <Ingredients
                    recipe={recipe}
                    plan={shown.plan}
                    scale={shown.scale}
                    waiting={amounts.waiting}
                    marks={marks}
                    reasons={reasons}
                    opening={opening}
                    kitchen={kitchen}
                    onTool={openTool}
                    sheet={{
                      settling,
                      cooking: !!here.cook,
                      onChange,
                      onRefresh: onReload,
                      onEdit: (focus) => onEdit({ focus }),
                    }}
                  />
                </div>
                <div className="md:col-span-3">
                  <Steps
                    recipe={recipe}
                    amounts={shown}
                    time={cook.time}
                    place={cook.place}
                    note={cook.note}
                  />
                </div>
              </div>
              <LinkedRecipes
                key={recipe.revision_id}
                recipe={recipe}
                amounts={amounts}
                marks={marks}
                reasons={reasons}
                opening={opening}
                kitchen={kitchen}
                settling={settling}
                onTool={openTool}
                onOpen={onOpen}
              />
            </div>
          </TabPanel>
          <TabPanel value="diagram" tabIndex={-1}>
            <RecipeDiagram
              recipe={recipe}
              state={diagram}
              arrangement={arrangement}
              amounts={amounts}
              kitchen={kitchen}
              making={
                noChecking ? null : (
                  <MakeDiagram recipe={recipe} drafts={drafts} />
                )
              }
              onRepair={archived ? undefined : edit}
              onRefresh={onReload}
            />
          </TabPanel>
          {/* Nothing about shopping stands between the step that cooks and the others. */}
          {here.cook && strip}
          <RecipeTools
            recipe={recipe}
            opened={opened}
            open={tool?.name ?? null}
            onClose={() => {
              setTool(null);
              focusInView(menuButton.current);
            }}
            amounts={amounts}
            view={view}
            rowOrder={arrangement.rows}
            hidden={kitchen}
            used={
              <ChangeWhatIUse
                recipe={recipe}
                choices={choices}
                amounts={amounts}
                cooking={!!here.cook}
                open={tool?.name === "cook" && !kitchen}
              />
            }
            onChange={onChange}
            onRefresh={onReload}
            onImport={onImport}
            onImage={onImage}
          />
        </div>
      </Tabs>
      <ArchiveDialog
        {...question}
        open={asking === "archive"}
        onClose={() => setAsking(null)}
        onArchived={(next) => {
          setAsking(null);
          onChange(next);
          sayArchived(() => void unarchive.unarchive(next));
        }}
      />
      <VariantDialog
        {...question}
        open={asking === "variant"}
        onClose={() => setAsking(null)}
        onMade={(made) => {
          setAsking(null);
          onOpen(made.id);
        }}
      />
      <ChangePicture
        {...question}
        open={asking === "picture"}
        onClose={() => setAsking(null)}
        onSaved={(saved, inSheet) => {
          setPicture({ picture: saved, over: shown.summary, inSheet });
          amounts.reread();
        }}
        onChanged={amounts.reread}
        unarchive={unarchive}
      />
    </article>
  );
}
