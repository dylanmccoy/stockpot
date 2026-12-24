import { PreferencesPanel } from "../PreferencesPanel";
import { useGo } from "./address";
import { Old } from "./Old";

export function Preferences() {
  const go = useGo();
  return (
    <Old title="Learning preferences">
      <PreferencesPanel onClose={() => go("/recipes")} />
    </Old>
  );
}
