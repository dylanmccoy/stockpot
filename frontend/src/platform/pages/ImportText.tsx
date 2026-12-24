import type { Recipe } from "../api";
import { InterchangePanel } from "../InterchangePanel";
import { useGo } from "./address";
import { Old } from "./Old";
import { useVisit } from "./visit";

export function ImportText() {
  const go = useGo();
  const visit = useVisit();
  return (
    <Old title="Import text">
      <InterchangePanel<Recipe>
        mode="import"
        initialFormat="yaml"
        initialContent=""
        onSaved={(saved) => {
          visit.saved.current = saved;
          go("/recipes/" + saved.id, { replace: true });
          return Promise.resolve();
        }}
        onCancel={() => go("/recipes")}
      />
    </Old>
  );
}
