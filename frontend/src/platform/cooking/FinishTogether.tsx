import { useId } from "react";
import { useGo } from "../pages/address";
import { Button } from "../parts/Button";
import { scheduleOf } from "./cooks";
import { question, saidOfMeal } from "./presses";
import { useCooking } from "./useCooking";

/**
 * Starts a saved meal, or goes on with the cook of it, and opens when to start each dish. A plan
 * belongs to a cook, so there is none before.
 */
export function FinishTogether({
  mealId,
  blocked,
  dishTitle,
}: {
  /** Null for a meal that was never saved. */
  mealId: string | null;
  /** What to do before it can be pressed, or "". */
  blocked: string;
  /** Names a dish of the meal. */
  dishTitle: (dishId: string) => string | undefined;
}) {
  const go = useGo();
  const { startMeal, said, presses, sending } = useCooking();
  const about = useId();
  const key = mealId === null ? "" : saidOfMeal(mealId);
  const own = presses.filter(({ recipe }) => recipe === key);
  const starting = own.some(({ name }) => sending.includes(name));
  const press = async () => {
    const cook = mealId && (await startMeal(mealId, dishTitle));
    // Someone who has gone elsewhere finds it in the bar.
    if (cook) go(scheduleOf({ id: cook }));
  };
  return (
    <div data-ui className="grid justify-items-start gap-2 py-2">
      <Button
        disabled={!mealId || !!blocked}
        busy={starting && "Starting…"}
        aria-describedby={about}
        onClick={() => void press()}
      >
        Finish together
      </Button>
      <p id={about}>
        {blocked ||
          "This starts cooking now, as the meal was saved, and plans when to start each dish."}
      </p>
      <div role="status" className="grid gap-2 font-semibold empty:hidden">
        {said[key] && <p>{said[key]}</p>}
        {own
          .filter(({ name }) => !sending.includes(name))
          .map((each) => (
            <p key={each.name}>{question(each)}</p>
          ))}
      </div>
    </div>
  );
}
