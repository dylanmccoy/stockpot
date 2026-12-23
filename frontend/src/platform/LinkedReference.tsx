import { useEffect, useState, type ReactNode } from "react";
import type { Recipe } from "./api";
import type { MealPreview } from "./mealApi";
import { MealDiagram, type MealReading } from "./MealReference";
import type { ComponentChoice } from "./PlanBatches";
import type { CookPlanView } from "./RecipeFormat";
import { errorText, usePanelRequest } from "./usePanelRequest";

const DISH = "temp:recipe";

/**
 * The plan's linked choices, with every line of its batches pinned. A meal lets stock pick
 * among a batch's alternatives, and a cooking plan does not. A line that waits for its amount
 * stays out, because naming it would confirm it.
 */
function linkedChoices(plan: CookPlanView): ComponentChoice[] {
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

/** This revision as its author wrote it: the first choice of every line, and nothing left out. */
function asWritten({ document, revision_id }: Recipe): CookPlanView {
  const requirements = document.ingredients.flatMap((line) =>
    (line.interpretation?.requirements ?? []).map((requirement) => ({
      id: requirement.id!,
      choices: requirement.choices.map(({ id }) => ({ id: id! })),
      optional: !!(requirement.optional || line.optional),
    })),
  );
  return {
    revision_id,
    requirements,
    selections: Object.fromEntries(
      requirements.map(({ id, choices }) => [
        id,
        {
          choice_id: choices[0].id,
          included: true,
          inclusion_explicit: false,
          explicit: false,
          substitute: null,
          substitution_factor: "1",
          scale_mode: "normal",
          custom_factor: "1",
        },
      ]),
    ),
  };
}

/**
 * A recipe and its cooking plan as a meal of one dish. The plan's choices are sent as the
 * cook's own, since a meal refuses an alternative that only stock picked.
 */
function asMeal(recipe: Recipe, plan: CookPlanView) {
  const selections = Object.fromEntries(
    (plan.requirements ?? []).flatMap((line) => {
      const chosen = line.id && plan.selections?.[line.id];
      if (!chosen) return [];
      return [
        [
          line.id,
          {
            ...chosen,
            explicit: chosen.explicit || line.choices.length > 1,
            inclusion_explicit: chosen.inclusion_explicit || !!line.optional,
          },
        ],
      ];
    }),
  );
  return {
    multiplier: "1",
    dishes: [
      {
        id: DISH,
        recipe_id: recipe.id,
        revision_id: recipe.revision_id,
        included: true,
        factor: plan.scale ?? "1",
        selections,
        component_choices: linkedChoices(plan),
      },
    ],
  };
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
  const planned = plan ?? asWritten(recipe);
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
