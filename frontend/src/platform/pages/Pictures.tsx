import { useState } from "react";
import { useParams } from "react-router-dom";
import { ImageReview } from "../ImageReview";
import { Loading } from "../parts/States";
import { useGo, useOwnPanel } from "./address";
import { useModeOnPage } from "./mode";
import { NotFound } from "./NotFound";
import { Old } from "./Old";

export function Pictures() {
  const go = useGo();
  const panel = useOwnPanel();
  const { id = null } = useParams();
  const { waiting } = useModeOnPage();
  const [missing, setMissing] = useState<string | null>(null);
  if (id && missing === id) return <NotFound />;
  if (waiting)
    return (
      <Old title="Recipe pictures">
        <Loading words="Loading this page…" />
      </Old>
    );
  return (
    <Old title="Recipe pictures">
      <ImageReview
        key={panel.key}
        id={id}
        onOpen={(next, replace) =>
          panel.open("/images" + (next ? "/" + next : ""), replace)
        }
        onMissing={() => setMissing(id)}
        onClose={() => go("/recipes")}
        onManual={() => go("/recipes/new")}
        onRecipe={(recipe, convert) =>
          go("/recipes/" + recipe + (convert ? "/convert" : ""))
        }
      />
    </Old>
  );
}
