import { useState } from "react";
import { useParams } from "react-router-dom";
import { MealEditor } from "../MealEditor";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, useInside, usePageTitle } from "./address";
import { NotFound } from "./NotFound";
import { useReading } from "./useReading";

/** The meal in the address, `new` for one that has no record yet, or without either the list. */
export function SavedMeals() {
  useDeviceTheme();
  usePageTitle("Saved meals");
  const go = useGo();
  const inside = useInside();
  const { id = null } = useParams();
  const [missing, setMissing] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { kitchen, controls, enter, isOffered } = useReading(
    open && "meal:" + open,
    false,
  );
  if (id && missing === id) return <NotFound />;
  return (
    <main data-ui>
      {/* No box of its own, because the bar inside sticks to the top of the whole page. */}
      <div data-old className="contents">
        {controls}
      </div>
      <MealEditor
        id={id}
        onOpen={(next, replace) =>
          go("/meals/" + (next ?? "saved"), { replace })
        }
        onMissing={() => setMissing(id)}
        onOpenRecipe={(recipe) => go("/recipes/" + recipe)}
        onCook={(session) => go("/cooking/" + session)}
        onPastCooks={(meal) => inside.enter("/meals/" + meal + "/cooks")}
        kitchen={kitchen}
        onReading={setOpen}
        onKitchen={enter}
        kitchenLater={!isOffered}
      />
    </main>
  );
}
