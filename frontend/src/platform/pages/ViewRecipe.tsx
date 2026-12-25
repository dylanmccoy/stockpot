import { useEffect, useState } from "react";
import { finishOf } from "../cooking/cooks";
import { useMode } from "../mode";
import { Problem } from "../parts/Section";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { RecipePage } from "../RecipePage";
import { useGo, useInside, usePageTitle } from "./address";
import type { ConvertState } from "./ConvertRecipe";
import { useRecipe } from "./Recipe";
import { useReading } from "./useReading";
import { useVisit } from "./visit";

export function ViewRecipe() {
  useDeviceTheme();
  usePageTitle("Recipe");
  const go = useGo();
  const { enter } = useInside();
  const { recipe, show, reload, error, setRequest } = useRecipe();
  const { plan, update, diagramOf } = useVisit();
  const [onDiagram] = useState(() => diagramOf.current === recipe.id);
  useEffect(() => {
    diagramOf.current = "";
  }, [diagramOf]);
  // Its menu opens kitchen view. In dev mode the old button stays on top too (U05A-D7).
  // The page is steady through `useReading`, so it needs no `useModeOnPage`.
  const { dev, waiting } = useMode();
  const reading = useReading("recipe:" + recipe.id, dev);
  const address = "/recipes/" + recipe.id;
  // A plan belongs to the revision it was made for.
  const planKey = recipe.id + ":" + recipe.revision_id;
  return (
    <main data-ui>
      {/* No box of its own, because the bar inside sticks to the top of the whole page. */}
      <div data-old className="contents">
        {reading.controls}
      </div>
      {error && <Problem>{error}</Problem>}
      <RecipePage
        key={recipe.id}
        recipe={recipe}
        waiting={waiting}
        kitchen={reading.kitchen}
        onKitchen={reading.enter}
        plan={plan?.key === planKey ? plan.plan : null}
        onPlan={(shown) =>
          update({ plan: shown && { key: planKey, plan: shown } })
        }
        onCook={(id) => enter("/cooking/" + id)}
        onFinish={(id) => enter(finishOf({ id }))}
        onChange={show}
        onReload={() => void reload()}
        onOpen={(id) => go("/recipes/" + id)}
        onEdit={(request) => {
          setRequest(request ?? null);
          enter(address + "/edit");
        }}
        onConvert={(prompt) =>
          enter(address + "/convert", { prompt } satisfies ConvertState)
        }
        onCheckDiagram={(draft) => enter(address + "/diagram/" + draft)}
        onDiagram={onDiagram}
        onPastCooks={() => enter(address + "/cooks")}
        onHistory={() => enter(address + "/history")}
        onInterchange={(mode, format) =>
          enter(
            address +
              (mode === "edit" ? "/edit-text" : "/export") +
              "?format=" +
              format,
          )
        }
        onImport={(id) => go("/imports/" + id)}
        onImage={(id) => go("/images/" + id)}
        onLibrary={() => go("/recipes")}
      />
    </main>
  );
}
