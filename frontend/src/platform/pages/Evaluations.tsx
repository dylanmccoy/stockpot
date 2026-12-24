import { EvaluationPanel } from "../EvaluationPanel";
import { useGo } from "./address";
import { Old } from "./Old";

export function Evaluations() {
  const go = useGo();
  return (
    <Old title="Evaluation runs">
      <EvaluationPanel onClose={() => go("/recipes")} />
    </Old>
  );
}
