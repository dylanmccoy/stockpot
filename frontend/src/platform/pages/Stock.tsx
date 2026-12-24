import { StockPanel } from "../StockPanel";
import { useGo } from "./address";
import { Old } from "./Old";

export function Stock() {
  const go = useGo();
  return (
    <Old title="Stock">
      <StockPanel onClose={() => go("/recipes")} />
    </Old>
  );
}
