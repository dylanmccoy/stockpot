import { useCallback, useEffect, useRef, useState } from "react";
import type { Recipe, Reply, StepDetails } from "../api";
import type { Totals } from "../mealApi";
import type { CookPlanView } from "./planView";
import { errorText, usePanelRequest } from "../usePanelRequest";
import { inOwnWords, linksAsWritten, previewBody, totalsOf } from "./planView";
import type { Choices } from "./plan/useChoices";
import { sameScale } from "./servings";

export type Summary = Reply<"ScaledSummary">;

/** Everything on the page that depends on the servings, all for the same scale. */
export type Amounts = {
  scale: string;
  /** Null when only the words of the steps are known. */
  steps: StepDetails[] | null;
  /** What is missing at this scale. Null while it loads or when it could not be read. */
  summary: Summary | null;
  /** The cook's plan for this revision at this scale. Null shows the recipe as written. */
  plan: CookPlanView | null;
  /** The recipe together with the recipes it links to. */
  linked: Totals | null;
};
type Shown = Amounts & {
  /** What the household said last after cooking it. */
  note: string | null;
  summaryError: string;
  /** Why the linked recipes are missing. */
  linkedError: string;
  /** What this is the answer to. */
  recipe: Recipe | null;
  cook: CookPlanView | null;
  attempt: number;
};

/** The reply to a save says nothing about notes, so the one on the page stays until the next read. */
const noteOf = ({ last_note }: Recipe, before: string | null) =>
  last_note === undefined ? before : last_note;

/** The recipe as written, which needs no answer from the server. */
const asWritten = (recipe: Recipe, note: string | null): Shown => ({
  ...{ scale: "1", steps: recipe.step_details ?? null },
  ...{ summary: null, summaryError: "", plan: null },
  ...{ linked: null, linkedError: "" },
  ...{ note: noteOf(recipe, note), recipe: null, cook: null, attempt: 0 },
});

export const linksRecipes = ({ document }: Recipe) =>
  !!document.components?.some((use) => use.recipe_id);

/** The page says so. */
export const STALE_PLAN =
  "The recipe changed after you saved your cooking plan, so Cook does not use it";
const NOT_DRAWN =
  "The linked recipes are not shown, because one of them or a choice for it has changed. Look at “Change what I use”.";

/**
 * The amounts for the servings on the page. The list, the steps, the diagram and what is missing
 * change together once every answer is in. Until then `shown` keeps the old ones, and `asked` is
 * what the cook wants. The last press counts. If that cannot be worked out, `asked` goes back and
 * `failed` says which scale it was.
 *
 * The page opens at the scale of the cook's saved plan if that is known while the controls are
 * still held back (`opening`). Later it changes nothing. It never shows an unsaved choice, because
 * Cook does not use one.
 *
 * While the household cooks the recipe, `cooking` is what was pinned for that and takes the place of
 * the plan. The page follows its servings unless the cook has picked others. The servings of the
 * planned meal that the page was opened from (`startAt`) are no such pick.
 */
export function useAmounts({
  recipe,
  choices: { saved, loading: reading, failed: unread, old, load },
  cooking = null,
  cookId = null,
  opening,
  onReload,
}: {
  recipe: Recipe;
  /** What this person saved for the recipe. */
  choices: Pick<Choices, "saved" | "loading" | "failed" | "old" | "load">;
  cooking?: CookPlanView | null;
  /** The cook that `cooking` is of. */
  cookId?: string | null;
  opening: boolean;
  /** Reads the recipe again, because someone changed it. */
  onReload: () => void;
}) {
  const { read } = usePanelRequest();
  const [asked, ask] = useState<{
    scale: string;
    by: "recipe" | "plan" | "planned" | "cooking" | "cook";
  }>({ scale: "1", by: "recipe" });
  const [state, setShown] = useState<Shown>(() => asWritten(recipe, null));
  const [problem, setFailed] = useState<{
    of: string;
    scale: string;
    stale: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const revision = recipe.id + ":" + recipe.revision_id;
  // It says something about one revision, so it ends when the page shows another.
  const failed = problem?.of === revision ? problem : null;
  const newest: CookPlanView | null = cooking ?? saved;
  const cook = newest?.revision_id === recipe.revision_id ? newest : null;
  const planScale = cook?.scale ?? "1";

  const [at, setAt] = useState(revision);
  // While rendering, so that the requests below count as part of opening the page.
  const [followed, setFollowed] = useState<CookPlanView | null>(null);
  if (followed !== cook) {
    setFollowed(cook);
    const follows =
      cook === cooking
        ? asked.by !== "cook"
        : opening && !["cook", "planned"].includes(asked.by);
    if (cook && follows) {
      if (!sameScale(asked.scale, planScale))
        ask({ scale: planScale, by: cook === cooking ? "cooking" : "plan" });
      setFailed(null);
    } else if (!cook && asked.by === "plan")
      // The recipe or the plan moved on without the other. The servings that the cook looks at stay.
      ask({ scale: asked.scale, by: "cook" });
  }

  // Another revision has other lines, so nothing of the old one stays.
  let shown = state;
  if (at !== revision) {
    shown = asWritten(recipe, state.note);
    setAt(revision);
    setShown(shown);
  }

  const wanted = useRef(shown);
  wanted.current = shown;
  const reload = useRef(onReload);
  reload.current = onReload;
  const scale = asked.scale;
  // Without an answer about the plan the page still opens, a little later.
  const ready = !reading || !opening;
  /** The version that was read again because the server judged with another. Once is enough. */
  const readAgain = useRef<string | null>(null);
  const loadPlan = useRef(load);
  loadPlan.current = load;
  useEffect(() => {
    const before = wanted.current;
    if (
      !ready ||
      (before.recipe === recipe &&
        before.cook === cook &&
        before.attempt === attempt &&
        sameScale(before.scale, scale))
    )
      return;
    let current = true;
    const id = encodeURIComponent(recipe.id);
    const at = "?scale=" + encodeURIComponent(scale);
    const links = linksRecipes(recipe) && !recipe.archived;
    const planned = sameScale(scale, planScale);
    const complete = sameScale(scale, "1") && !!recipe.step_details;
    const pinned = !!cooking && cook === cooking;
    const judged = pinned
      ? cookId && "&cook_session_id=" + encodeURIComponent(cookId)
      : cook?.version
        ? "&plan=true"
        : "";
    const preview = async () => {
      const body = previewBody(recipe, cook, scale, pinned);
      const ask = async (about: typeof body) =>
        totalsOf(await read<Reply<"MealPreview">>("/meals/preview", about));
      const answer = await ask(body);
      if (cook || !answer) return answer;
      const again = linksAsWritten(body, answer);
      const own = again ? await ask(again) : answer;
      return own && inOwnWords(own);
    };
    void Promise.allSettled([
      complete ? recipe : read<Recipe>("/recipes/" + id + at),
      read<Summary>("/recipe-summaries/" + id + at + (judged || "")),
      links || (!planned && !recipe.archived) ? preview() : null,
    ]).then(([details, summary, previewed]) => {
      if (!current) return;
      const value = <T>(answer: PromiseSettledResult<T | null>) =>
        answer.status === "fulfilled" ? answer.value : null;
      const why = (answer: PromiseSettledResult<unknown>) =>
        answer.status === "rejected" ? errorText(answer.reason) : "";
      const got = value(details);
      const lacks = value(summary);
      const dish = value(previewed)?.dishes[0] ?? null;
      // Another device saved or removed the choices since they were read here.
      if (!pinned && cook?.version && lacks) {
        const which = revision + ":" + cook.version;
        if (
          lacks.plan_version !== cook.version &&
          readAgain.current !== which
        ) {
          readAgain.current = which;
          void loadPlan.current().catch(() => undefined);
        }
      }
      const stale = [got, lacks].some(
        (each) => !!each && each.revision_id !== recipe.revision_id,
      );
      // A recipe at its own servings needs no plan. An archived one gets none.
      const drawn =
        planned || !!dish || (!!recipe.archived && sameScale(scale, "1"));
      // The same servings are on screen already, so only the part that failed is missing.
      const again = sameScale(before.scale, scale);
      if (stale || (!again && (!got || !lacks || !drawn))) {
        setFailed({ of: revision, scale, stale });
        if (stale && again) setShown({ ...before, recipe, cook, attempt });
        ask({ scale: before.scale, by: "cook" });
        return;
      }
      setShown({
        scale,
        steps: got?.step_details ?? before.steps,
        // What it said of the same question stays until there is an answer, so no mark goes away.
        summary:
          lacks ??
          (again &&
          before.recipe === recipe &&
          before.cook?.version === cook?.version
            ? before.summary
            : null),
        summaryError: why(summary),
        // Only the dish says which foods stock picks in the linked recipes, as a cook does.
        plan: (dish && cook
          ? dish
          : planned
            ? cook
            : dish) as CookPlanView | null,
        linked: links ? value(previewed) : null,
        linkedError:
          !links || value(previewed)
            ? ""
            : why(previewed)
              ? "The linked recipes could not be worked out. " + why(previewed)
              : NOT_DRAWN,
        note: got ? noteOf(got, before.note) : before.note,
        ...{ recipe, cook, attempt },
      });
    });
    return () => {
      current = false;
    };
  }, [
    read,
    recipe,
    cook,
    cooking,
    cookId,
    planScale,
    scale,
    attempt,
    ready,
    revision,
  ]);

  const change = useCallback((next: string) => {
    setFailed(null);
    ask({ scale: next, by: "cook" });
  }, []);
  const startAt = useCallback((scale: string) => {
    ask({ scale, by: "planned" });
  }, []);
  return {
    /** What is on the page now. */
    shown: shown as Omit<Shown, "recipe" | "cook" | "attempt">,
    /** The scale the cook asked for last. */
    asked: scale,
    /** The page still has the recipe's own servings, because nothing and nobody asked for others. */
    untouched: asked.by === "recipe",
    /** The amounts on the page are still for other servings. */
    waiting: !sameScale(shown.scale, scale),
    /** What is missing and the linked recipes are still being worked out. */
    loading: shown.recipe !== recipe || shown.cook !== cook,
    failed,
    change,
    startAt,
    /** Goes to the servings of the plan, as a page does that opens with it. */
    followPlan: () => ask({ scale: planScale, by: "plan" }),
    /** Asks once more for what failed. */
    retry: () => {
      if (failed?.stale) reload.current();
      if (failed) change(failed.scale);
      setAttempt((n) => n + 1);
    },
    /** Reads what is on the page again, for the same servings. */
    reread: useCallback(() => setAttempt((n) => n + 1), []),
    /** The saved plan, or what is cooked, whatever servings are shown. */
    plan: {
      /** The one for this revision. */
      cook,
      scale: planScale,
      /** The servings on the page are the plan's and not the recipe's own. */
      followed:
        asked.by === "plan" && !!cook?.version && !sameScale(asked.scale, "1"),
      /** It was made for another revision, so nothing here uses it. */
      stale: !cooking && old,
      failed: !cooking && unread,
      waiting: !cooking && reading,
      /** It is what somebody cooks now, and not a plan of this person. */
      cooking: !!cooking && cook === cooking,
    },
  };
}
/** What the recipe takes of each recipe it links to, from the newest answer that says so. */
export const usesOf = ({ linked, plan }: Pick<Amounts, "linked" | "plan">) =>
  linked?.dishes[0]?.uses ?? plan?.uses ?? [];
export type AmountsOnPage = ReturnType<typeof useAmounts>;
