import { useEffect, useState, type ReactNode } from "react";
import { KitchenControls } from "../KitchenControls";
import { useSteadyPage } from "../steadyPage";
import { useVisit } from "./visit";

/**
 * For a page to read while cooking: it stays steady and can open in kitchen view. `reading` names
 * what is on it, such as `recipe:<id>`, or is null when nothing is open to read. Show `controls`
 * above it, and hide what is not for reading while `kitchen` is true rather than unmounting it, so
 * unsaved work stays.
 */
export function useReading(
  reading: string | null,
  /** Whether `controls` has the button to open kitchen view. Otherwise the page calls `enter`. */
  offer = true,
): {
  kitchen: boolean;
  controls: ReactNode;
  enter: () => void;
  /** Whether the settings of kitchen view are in, so that opening it moves nothing afterwards. */
  isOffered: boolean;
} {
  const { kitchenFor, update } = useVisit();
  const kitchen = !!reading && kitchenFor === reading;
  const [offered, setOffered] = useState<string | null>(null);
  useSteadyPage(reading);
  useEffect(
    () => () => {
      update({ kitchenFor: null });
      // It loads its settings again once this is opened anew.
      setOffered(null);
    },
    [reading, update],
  );
  return {
    kitchen,
    isOffered: !!reading && offered === reading,
    enter: () => update({ kitchenFor: reading }),
    controls: reading && (
      <KitchenControls
        key={reading}
        open={kitchen}
        offer={offer}
        onOffered={() => setOffered(reading)}
        onOpenChange={(open) => update({ kitchenFor: open ? reading : null })}
      />
    ),
  };
}
