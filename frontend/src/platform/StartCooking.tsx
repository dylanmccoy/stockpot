import { useId, useRef, useState } from "react";
import type { Body } from "./api";
import type { PlannedPart } from "./cookSessionApi";
import {
  newDishId,
  type MealDish,
  type MealPreview,
  type MealSelection,
  type PreviewBody,
} from "./mealApi";
import { MealTotals } from "./MealTotals";
import { pathNames, type ComponentChoice } from "./PlanBatches";
import { readable, readableText } from "./readableAmount";
import {
  isFinal,
  usePanelRequest,
  whyRefused,
  type Refusal,
} from "./usePanelRequest";

/** A preview the cook has seen, with the request it answered. */
export type ReviewedPlan = { body: PreviewBody; result: MealPreview };

/** The refusal in the cook's words, naming the dish and linked recipes it is about. */
function explain(
  why: Refusal,
  { result }: ReviewedPlan,
  names: Record<string, string>,
) {
  const dish = names[why.dish_id ?? ""];
  const uses = result.plan?.dishes.find((d) => d.dish_id === why.dish_id)?.uses;
  const linked = why.paths
    ?.map((path) => pathNames(uses ?? []).get(JSON.stringify(path)))
    .filter(Boolean);
  return [
    dish && dish[0].toUpperCase() + dish.slice(1) + ".",
    why.message,
    !!linked?.length && "Review " + linked.join(", ") + ".",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Starts cooking exactly what was reviewed. The plan stays as it is when the server refuses.
 * `onStale` works the preview out again, and the cook decides whether to start from it.
 */
export function StartCooking({
  reviewed,
  blocked,
  names,
  onStale,
  onStarted,
}: {
  reviewed: ReviewedPlan | null;
  /** Why cooking cannot start from what is on screen, or null. */
  blocked: string | null;
  /** Each dish as the screen calls it, by its ID. */
  names: Record<string, string>;
  onStale: () => void;
  onStarted: (id: string) => void;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const [refused, setRefused] = useState("");
  // Starts the server never confirmed. Only the very same request finds one again.
  const [unanswered, setUnanswered] = useState<string[]>([]);
  const reason = useId();
  const digest = reviewed?.result.preview_digest;
  const why =
    blocked ??
    (digest ? null : "The plan is not ready. Settle what it names first.");
  const body = why ? null : { ...reviewed!.body, preview_digest: digest };
  const asked = JSON.stringify(body);
  // Saving the meal moves its version, not the plan. A start that nobody confirmed is
  // found again only as it was sent, and the server refuses it if it never arrived.
  const planOnly = (request: string) =>
    JSON.stringify({ ...JSON.parse(request), version: null });
  const sent = body
    ? (unanswered.find((other) => planOnly(other) === planOnly(asked)) ?? asked)
    : asked;
  const start = () =>
    run(async () => {
      setRefused("");
      try {
        const started = await write<{ id: string }>(
          "/cook-sessions",
          "POST",
          JSON.parse(sent) as object,
        );
        if (started) onStarted(started.id);
      } catch (e) {
        const others = unanswered.filter((other) => other !== sent);
        setUnanswered(isFinal(e) ? others : [...others, sent]);
        if (!isFinal(e)) return;
        const refusal = whyRefused(e);
        if (!refusal?.stale) throw e;
        setRefused(explain(refusal, reviewed!, names));
        onStale();
      }
    });
  return (
    <section aria-label="Start cooking">
      {!!unanswered.length && (
        <p role="alert">
          The server did not confirm the start, so cooking may have started.{" "}
          {unanswered.every((other) => other === sent)
            ? "Start again to find out. It will not start twice."
            : "The plan or its stock changed since, so starting now can start another. Look first at what is cooking, at the bottom of the page."}
        </p>
      )}
      {error && <p role="alert">Cooking did not start. {error}</p>}
      {refused && (
        <p role="alert">
          Cooking did not start. {refused} Check the plan above, then start
          again.
        </p>
      )}
      <button
        type="button"
        disabled={!!why || busy}
        aria-describedby={why ? reason : undefined}
        onClick={() => void start()}
      >
        Start cooking
      </button>
      {why && <p id={reason}>{why}</p>}
    </section>
  );
}

/** What this needs of a cooking plan as the server returned it. */
type SavedPlan = {
  version: number;
  revision_id: string;
  current_revision: string;
  scale: string;
  selections: Record<string, MealSelection>;
  requirements: Array<{ id: string; optional: boolean }>;
  component_choices?: ComponentChoice[];
};

/** A cooking plan as the one dish of a meal, which is how it is previewed. */
export function planAsDish(
  id: string,
  recipeId: string,
  plan: Omit<SavedPlan, "version" | "current_revision">,
): MealDish {
  // A meal decides an optional line again unless its answer is explicit.
  const optional = new Set(
    plan.requirements.filter((r) => r.optional).map((r) => r.id),
  );
  return {
    id,
    recipe_id: recipeId,
    revision_id: plan.revision_id,
    included: true,
    factor: plan.scale,
    selections: Object.fromEntries(
      Object.entries(plan.selections).map(([id, chosen]) => [
        id,
        optional.has(id) ? { ...chosen, inclusion_explicit: true } : chosen,
      ]),
    ),
    component_choices: plan.component_choices ?? [],
  } satisfies Body<"Dish">;
}

const NOT_READY: Record<string, string> = {
  changed: "The recipe changed. Reload the saved plan.",
  archived: "Unarchive the recipe first.",
  missing: "The recipe is unavailable.",
};

/** The choices behind each amount, as they will be pinned. */
function Amounts({ part }: { part: PlannedPart }) {
  return (
    <ul>
      {part.requirements?.map((line) => (
        <li key={line.id}>
          {line.included
            ? (line.estimated ? "About " : "") +
              readableText(line.display) +
              " " +
              line.food
            : "Leave out " + line.food}
          {line.included &&
            line.choices.length > 1 &&
            (line.explicit ? " · Your choice" : " · Picked automatically")}
          {line.included && line.selection.substitute && " · Substitute"}
        </li>
      ))}
    </ul>
  );
}

/** Reviews a cooking plan and starts cooking it. Nothing is written before Start. */
export function StartFromPlan({
  recipe,
  plan,
  unsaved,
  onStarted,
}: {
  recipe: { id: string; archived?: boolean; document: { title: string } };
  plan: SavedPlan;
  /** The plan on screen has changes or conflicts that were not saved. */
  unsaved: boolean;
  onStarted: (id: string) => void;
}) {
  const { read, run, busy, error } = usePanelRequest();
  const [review, setReview] = useState<
    (ReviewedPlan & { plan: string }) | null
  >(null);
  // One name for good, so starting the same plan again repeats the same request.
  const dishId = useRef(newDishId());
  const title = recipe.document.title;
  const at = plan.revision_id + ":" + plan.version;
  const blocked = unsaved
    ? "Save the cooking plan first. It has unsaved changes."
    : recipe.archived
      ? "Unarchive the recipe first."
      : plan.revision_id !== plan.current_revision
        ? "This plan uses an earlier recipe revision. Discard it to cook the latest."
        : null;
  const reviewed = !blocked && review?.plan === at ? review : null;
  const work = () =>
    run(async () => {
      const body: PreviewBody = {
        multiplier: "1",
        dishes: [planAsDish(dishId.current, recipe.id, plan)],
      };
      const result = await read<MealPreview>("/meals/preview", body);
      if (result) setReview({ plan: at, body, result });
    });
  const dish = reviewed?.result.plan?.dishes[0] as
    | (PlannedPart & { batches?: Array<PlannedPart & { batch_id: string }> })
    | undefined;
  const names = Object.fromEntries(
    (reviewed?.body.dishes ?? []).map((d) => [d.id, title]),
  );
  return (
    <section aria-label="Cook this plan">
      <h4>Cook this plan</h4>
      <p>
        Start a cook session that keeps the recipe, amounts and choices as they
        are now. Stock stays as it is.
      </p>
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        disabled={!!blocked || busy}
        onClick={() => void work()}
      >
        {reviewed ? "Review the amounts again" : "Review before cooking"}
      </button>
      {reviewed && !dish && (
        <p role="status">
          {reviewed.result.dishes[0]?.flags
            .map((flag) => NOT_READY[flag])
            .join(" ") || "Its choices no longer fit the recipe."}
        </p>
      )}
      {dish && (
        <>
          <h5>Amounts at {readable(dish.scale ?? "1")}×</h5>
          <Amounts part={dish} />
          {dish.batches?.map((batch) => (
            <div key={batch.batch_id}>
              <h5>For its {batch.title} batch</h5>
              <Amounts part={batch} />
            </div>
          ))}
          <MealTotals result={reviewed!.result} names={names} current />
        </>
      )}
      <StartCooking
        reviewed={reviewed}
        blocked={
          blocked ?? (reviewed ? null : "Review the amounts before you start.")
        }
        names={names}
        onStale={() => void work()}
        onStarted={onStarted}
      />
    </section>
  );
}
