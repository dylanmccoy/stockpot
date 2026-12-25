import { useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { CookSession } from "../CookSession";
import { CookSessionList } from "../CookSessionList";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, useInside, usePageTitle } from "./address";
import { NotFound } from "./NotFound";
import { useVisit } from "./visit";

/** The cook session in the address, or without one those that can be resumed. */
export function Cooking() {
  const go = useGo();
  const { id } = useParams();
  const { hash } = useLocation();
  useDeviceTheme();
  usePageTitle("Cooking");
  const { lookAgain } = useVisit();
  const [missing, setMissing] = useState<string | null>(null);
  const { from } = useInside();
  // Back to the recipe it was started from.
  const close = () => (from?.startsWith("/recipes/") ? go(-1) : go("/recipes"));
  if (id && missing === id) return <NotFound />;
  return (
    <main data-ui>
      {id ? (
        <CookSession
          key={id}
          id={id}
          finish={hash === "#finish"}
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
    </main>
  );
}
