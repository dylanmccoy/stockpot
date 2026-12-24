import { useState } from "react";
import { useParams } from "react-router-dom";
import { CookSession } from "../CookSession";
import { CookSessionList } from "../CookSessionList";
import { useGo, useInside } from "./address";
import { NotFound } from "./NotFound";
import { Old } from "./Old";
import { useVisit } from "./visit";

/** The cook session in the address, or without one those that can be resumed. */
export function Cooking() {
  const go = useGo();
  const { id } = useParams();
  const { keepAwake, update, lookAgain } = useVisit();
  const [missing, setMissing] = useState<string | null>(null);
  const { from } = useInside();
  // Back to the recipe it was started from.
  const close = () => (from?.startsWith("/recipes/") ? go(-1) : go("/recipes"));
  if (id && missing === id) return <NotFound />;
  return (
    <Old title="Cooking">
      {id ? (
        <CookSession
          key={id}
          id={id}
          keepAwake={keepAwake}
          onKeepAwake={(keep) => update({ keepAwake: keep })}
          onOpenRecipe={(recipe) => go("/recipes/" + recipe)}
          onMissing={() => setMissing(id)}
          onEnded={lookAgain}
          onList={() => go("/cooking")}
          onClose={close}
        />
      ) : (
        <CookSessionList
          onOpen={(session) => go("/cooking/" + session)}
          onClose={close}
        />
      )}
    </Old>
  );
}
