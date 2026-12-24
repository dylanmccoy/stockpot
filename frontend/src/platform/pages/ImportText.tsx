import type { Recipe } from "../api";
import { InterchangePanel } from "../InterchangePanel";
import { useGo } from "./address";
import { DevPage } from "./mode";
import { Old } from "./Old";
import { useVisit } from "./visit";

export function ImportText() {
  const go = useGo();
  const visit = useVisit();
  return (
    <DevPage title="Import text">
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
    </DevPage>
  );
}
