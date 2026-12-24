import { useState } from "react";
import { useParams } from "react-router-dom";
import { ImageReview } from "../ImageReview";
import { useGo } from "./address";
import { NotFound } from "./NotFound";
import { Old } from "./Old";

export function Pictures() {
  const go = useGo();
  const { id = null } = useParams();
  const [missing, setMissing] = useState<string | null>(null);
  if (id && missing === id) return <NotFound />;
  return (
    <Old title="Recipe pictures">
      <ImageReview
        id={id}
        onOpen={(next, replace) =>
          go("/images" + (next ? "/" + next : ""), { replace })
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
