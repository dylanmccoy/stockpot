import { EvaluationPanel } from "../EvaluationPanel";
import { useGo } from "./address";
import { DevPage } from "./mode";
import { Old } from "./Old";

export function Evaluations() {
  const go = useGo();
  return (
    <DevPage title="Evaluation runs">
      <Old title="Evaluation runs">
        <EvaluationPanel onClose={() => go("/recipes")} />
      </Old>
    </DevPage>
  );
}
