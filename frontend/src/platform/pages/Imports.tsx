import { useState } from "react";
import { useParams } from "react-router-dom";
import { ImportWorkspace } from "../ImportWorkspace";
import { useGo } from "./address";
import { NotFound } from "./NotFound";
import { Old } from "./Old";

export function Imports() {
  const go = useGo();
  const { id = null } = useParams();
  const [missing, setMissing] = useState<string | null>(null);
  if (id && missing === id) return <NotFound />;
  return (
    <Old title="Imports">
      <ImportWorkspace
        id={id}
        onOpen={(next) => go("/imports" + (next ? "/" + next : ""))}
        onMissing={() => setMissing(id)}
        onClose={() => go("/recipes")}
      />
    </Old>
  );
}
