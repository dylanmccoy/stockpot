import type { Recipe } from "../../api";
import { Button } from "../../parts/Button";
import { Card } from "../../parts/Card";
import { listed } from "../shoppingWords";
import { STALE_PLAN } from "../useAmounts";
import { chosen, rebase, sameFoods } from "./choices";
import type { Choices } from "./useChoices";

type Doing = { busy: boolean; run: (action: () => Promise<void>) => void };

const doesNotFit = (lost: string[]) =>
  `Your choice for ${listed(lost)} does not fit the recipe any more, so it is left out.`;

/** Another device saved other choices first. Nothing can be saved until one of the two is taken. */
export function OtherChoices({
  choices: { work, base, latest, revision, keepMine, takeTheirs },
  busy,
  onSettled,
}: {
  choices: Choices;
  busy: boolean;
  /** Neither is waiting any more. `save` says that mine still have to be saved. */
  onSettled: (save: boolean) => void;
}) {
  if (!latest || !work || !base) return null;
  const {
    differs,
    lost,
    work: both,
  } = rebase(work, chosen(latest), base, latest);
  const newer = revision?.split(":")[0] !== latest.revision_id;
  return (
    <Card tone="notice" role="alert" className="grid gap-3 p-4">
      <p className="font-bold">
        {newer
          ? "The recipe changed since you chose these"
          : "Your choices were changed on another device"}
      </p>
      {differs.length > 0 ? (
        <ul>
          {differs.map(({ food, there, here }) => (
            <li key={food}>
              <b className="font-bold">{food}</b>: {there}{" "}
              {newer ? "in the recipe now" : "there"}, {here} here
            </li>
          ))}
        </ul>
      ) : (
        !lost.length && (
          <p>
            {!sameFoods(both, chosen(latest))
              ? "What you changed here fits together with that."
              : newer || sameFoods(work, both)
                ? "Nothing that you chose here is different now."
                : "You changed no food since your last save, so the foods chosen there stay."}
          </p>
        )
      )}
      {lost.length > 0 && <p>{doesNotFit(lost)}</p>}
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={busy}
          onClick={() => {
            keepMine();
            onSettled(!newer);
          }}
        >
          {newer ? "Keep what still fits" : "Keep mine and save"}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            takeTheirs();
            onSettled(false);
          }}
        >
          {newer ? "Start from the recipe" : "Take the others"}
        </Button>
      </div>
    </Card>
  );
}

/** Choices that were saved for an earlier recipe. Cook leaves them out until somebody moves them. */
export function OldChoices({
  recipe,
  choices: { saved, moveToNow },
  doing: { busy, run },
}: {
  recipe: Recipe;
  choices: Choices;
  doing: Doing;
}) {
  return (
    <Card tone="notice" className="grid gap-3 p-4">
      <p className="font-bold">{STALE_PLAN}</p>
      <p>Below is what you had chosen.</p>
      {recipe.archived ? null : (
        <Button
          className="justify-self-start"
          disabled={busy || !saved}
          onClick={() => run(moveToNow)}
        >
          Use them with the recipe as it is now
        </Button>
      )}
    </Card>
  );
}

/** What was left out of the choices that moved to the recipe as it is now. */
export const Lost = ({ lost }: { lost: string[] }) =>
  lost.length ? (
    <Card tone="notice" role="status" className="p-4">
      {doesNotFit(lost)}
    </Card>
  ) : null;
