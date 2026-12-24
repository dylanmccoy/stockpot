import { useState } from "react";
import { useParams } from "react-router-dom";
import { ImportWorkspace } from "../ImportWorkspace";
import { useGo, useOwnPanel } from "./address";
import { NotFound } from "./NotFound";
import { Old } from "./Old";

export function Imports() {
  const go = useGo();
  const panel = useOwnPanel();
  const { id = null } = useParams();
  const [missing, setMissing] = useState<string | null>(null);
  if (id && missing === id) return <NotFound />;
  return (
    <Old title="Imports">
      <ImportWorkspace
        key={panel.key}
        id={id}
        onOpen={(next) => panel.open("/imports" + (next ? "/" + next : ""))}
        onMissing={() => setMissing(id)}
        onClose={() => go("/recipes")}
      />
    </Old>
  );
}
