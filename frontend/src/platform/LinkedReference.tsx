import { useEffect, useState, type ReactNode } from "react";
import type { Recipe } from "./api";
import type { MealPreview, PreviewBody } from "./mealApi";
import { MealDiagram, type MealReading } from "./MealReference";
import type { ComponentChoice, PlanBatch } from "./PlanBatches";
import type { CookPlanView } from "./RecipeFormat";
import { planAsDish } from "./StartCooking";
import { errorText, usePanelRequest } from "./usePanelRequest";

const DISH = "temp:recipe";

/**
 * The plan's linked choices, with every line of its batches pinned. A meal lets stock pick
 * among a batch's alternatives, and a cooking plan does not. A line that waits for its amount
 * stays out, because naming it would confirm it.
 */
function linkedChoices(plan: Planned): ComponentChoice[] {
  const choices = new Map(
    (plan.component_choices ?? []).map((c) => [JSON.stringify(c.path), c]),
  );
  for (const { paths, revision_id, output_id, inputs } of plan.batches ?? []) {
    const pinned = Object.fromEntries(
      inputs
        .filter((input) => !input.pending)
        .map((input) => [
          input.requirement_id,
          { ...input.selection, explicit: true },
        ]),
    );
    for (const path of paths) {
      const at = JSON.stringify(path);
      const old = choices.get(at) ?? {
        path,
        revision_id,
        output_id,
        separate: false,
        selections: {},
        measurement_context: "",
      };
      choices.set(at, { ...old, selections: { ...old.selections, ...pinned } });
    }
  }
  return [...choices.values()];
}

type Planned = Omit<Parameters<typeof planAsDish>[2], "requirements"> & {
  requirements: Array<{ id: string; optional: boolean; choices: unknown[] }>;
  batches?: PlanBatch[];
};
const fromPlan = (plan: CookPlanView): Planned => ({
  ...plan,
  scale: plan.scale ?? "1",
  selections: plan.selections ?? {},
  requirements: (plan.requirements ?? []).flatMap(
    ({ id, optional, choices }) =>
      id ? [{ id, optional: !!optional, choices }] : [],
  ),
});

/** This revision as its author wrote it: the first choice of every line, and nothing left out. */
function asWritten({ document, revision_id }: Recipe): Planned {
  const requirements = document.ingredients.flatMap((line) =>
    (line.interpretation?.requirements ?? []).map((requirement) => ({
      id: requirement.id!,
      optional: !!(requirement.optional || line.optional),
      choices: requirement.choices,
    })),
  );
  return {
    revision_id,
    scale: "1",
    requirements,
    selections: Object.fromEntries(
      requirements.map(({ id, choices }) => [
        id,
        { choice_id: choices[0].id! },
      ]),
    ),
  };
}

/**
 * A plan as a meal of one dish. Its choices are sent as the cook's own, since a meal refuses
 * an alternative that only stock picked and would pick again where one is left open.
 */
function asMeal(recipe: Recipe, plan: Planned): PreviewBody {
  const dish = planAsDish(DISH, recipe.id, {
    ...plan,
    component_choices: linkedChoices(plan),
  });
  for (const { id, choices } of plan.requirements)
    if (dish.selections[id] && choices.length > 1)
      dish.selections[id] = { ...dish.selections[id], explicit: true };
  return { multiplier: "1", dishes: [dish] };
}

/** The recipe with the recipes it links to, or its own diagram when those cannot be drawn. */
export function LinkedReference({
  recipe,
  plan,
  waiting,
  reading,
  children,
}: {
  recipe: Recipe;
  /** The cooking plan on the page, or null to read this revision as written. */
  plan: CookPlanView | null;
  /** Whether that plan is still on its way. */
  waiting: boolean;
  reading: MealReading;
  /** This recipe's own diagram. */
  children: ReactNode;
}) {
  const { read } = usePanelRequest();
  const [shown, setShown] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [reply, setReply] = useState<{
    asked: string;
    result?: MealPreview;
    error?: string;
  } | null>(null);
  const planned = plan ? fromPlan(plan) : asWritten(recipe);
  const body = asMeal(recipe, planned);
  const asked = JSON.stringify([body, attempt]);
  const wanted = shown && !waiting && !recipe.archived;

  useEffect(() => {
    if (!wanted) return;
    let current = true;
    const preview = async () => {
      const first = await read<MealPreview>("/meals/preview", body);
      const batches = first?.plan?.dishes[0].batches;
      if (plan || !current || !batches?.some((b) => b.inputs.length))
        return first;
      // Only now are the batches known. Ask again, so that stock picks nothing in them either.
      return read<MealPreview>(
        "/meals/preview",
        asMeal(recipe, { ...planned, batches }),
      );
    };
    preview().then(
      (result) => {
        if (current && result) setReply({ asked, result });
      },
      (e) => {
        if (current) setReply({ asked, error: errorText(e) });
      },
    );
    return () => {
      current = false;
    };
  }, [asked, wanted]); // eslint-disable-line react-hooks/exhaustive-deps

  if (recipe.archived)
    return (
      <>
        <p>
          Only this recipe’s own steps are drawn. Unarchive it to draw its
          linked recipes too.
        </p>
        {children}
      </>
    );
  // A reply for another plan or revision is never drawn.
  const answer = reply?.asked === asked ? reply : null;
  return (
    <>
      <div className="layout-switch">
        <button
          type="button"
          aria-pressed={shown}
          onClick={() => setShown((on) => !on)}
        >
          Show linked recipes
        </button>
      </div>
      {!shown ? (
        children
      ) : answer?.result?.plan ? (
        <MealDiagram
          plan={answer.result.plan}
          names={{ [DISH]: recipe.document.title }}
          reading={reading}
          serve={false}
        />
      ) : !answer ? (
        <p role="status">Working out the linked recipes…</p>
      ) : (
        <>
          <p role="alert">
            {answer.error
              ? `The linked recipes could not be worked out. ${answer.error}`
              : "The linked recipes are not drawn, because this recipe or a choice in its cooking plan has changed. Reload the recipe and review its plan."}
          </p>
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
          {children}
        </>
      )}
    </>
  );
}
