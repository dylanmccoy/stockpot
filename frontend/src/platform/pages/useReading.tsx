import { useEffect, type ReactNode } from "react";
import { KitchenControls } from "../KitchenControls";
import { useSteadyPage } from "../steadyPage";
import { useVisit } from "./visit";

/**
 * For a page to read while cooking: it stays steady and can open in kitchen view. `reading` names
 * what is on it, such as `recipe:<id>`, or is null when nothing is open to read. Show `controls`
 * above it, and hide what is not for reading while `kitchen` is true rather than unmounting it, so
 * unsaved work stays.
 */
export function useReading(reading: string | null): {
  kitchen: boolean;
  controls: ReactNode;
} {
  const { kitchenFor, update } = useVisit();
  const kitchen = !!reading && kitchenFor === reading;
  useSteadyPage(reading);
  useEffect(() => () => update({ kitchenFor: null }), [reading, update]);
  return {
    kitchen,
    controls: reading && (
      <KitchenControls
        key={reading}
        open={kitchen}
        onOpenChange={(open) => update({ kitchenFor: open ? reading : null })}
      />
    ),
  };
}
