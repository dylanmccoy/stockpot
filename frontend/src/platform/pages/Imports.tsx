import { useState } from "react";
import { useParams } from "react-router-dom";
import { ImportWorkspace } from "../ImportWorkspace";
import { Loading } from "../parts/States";
import { useGo, useOwnPanel } from "./address";
import { useModeOnPage } from "./mode";
import { NotFound } from "./NotFound";
import { Old } from "./Old";

export function Imports() {
  const go = useGo();
  const panel = useOwnPanel();
  const { id = null } = useParams();
  const { waiting } = useModeOnPage();
  const [missing, setMissing] = useState<string | null>(null);
  if (id && missing === id) return <NotFound />;
  if (waiting)
    return (
      <Old title="Imports">
        <Loading words="Loading this page…" />
      </Old>
    );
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
