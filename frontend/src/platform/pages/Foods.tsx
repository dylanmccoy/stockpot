import { CatalogPanel } from "../Catalog";
import { useGo } from "./address";
import { Old } from "./Old";

export function Foods() {
  const go = useGo();
  return (
    <Old title="Foods">
      <CatalogPanel
        onClose={() => go("/recipes")}
        onRecipe={(id) => go("/recipes/" + id)}
      />
    </Old>
  );
}
