import { AccountPanel } from "../AccountPanel";
import { useGo } from "./address";
import { Old } from "./Old";

export function Account() {
  const go = useGo();
  return (
    <Old title="Account">
      <AccountPanel onClose={() => go("/recipes")} />
    </Old>
  );
}
