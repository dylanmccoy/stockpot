import { useLayoutEffect, useState } from "react";
import { useNavigationType, useParams } from "react-router-dom";
import * as drafts from "../mealDrafts";
import { MealEditor } from "../MealEditor";
import { useGo, useInside } from "./address";
import { NotFound } from "./NotFound";
import { Old } from "./Old";
import { useReading } from "./useReading";

/** The meal in the address, `new` for one that has no record yet, or without either the list. */
export function Meals() {
  const go = useGo();
  const { enter } = useInside();
  const { id = null } = useParams();
  const [missing, setMissing] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { kitchen, controls } = useReading(open && "meal:" + open);
  const pressed = useNavigationType() === "PUSH";
  // Opening Meals goes on with a meal that was never saved. "All meals" still shows the list.
  useLayoutEffect(() => {
    const kept = drafts.oneOff();
    if (!id && pressed && kept && (kept.saving || drafts.isUnsaved(kept)))
      go("/meals/new", { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (id && missing === id) return <NotFound />;
  return (
    <Old title="Meals">
      {controls}
      <MealEditor
        id={id}
        onOpen={(next, replace) =>
          go("/meals" + (next ? "/" + next : ""), { replace })
        }
        onMissing={() => setMissing(id)}
        onClose={() => go("/recipes")}
        onOpenRecipe={(recipe) => go("/recipes/" + recipe)}
        onCook={(session) => go("/cooking/" + session)}
        onPastCooks={(meal) => enter("/meals/" + meal + "/cooks")}
        kitchen={kitchen}
        onReading={setOpen}
      />
    </Old>
  );
}
