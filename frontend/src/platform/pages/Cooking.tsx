import { useParams } from "react-router-dom";
import { CookSession } from "../CookSession";
import { CookSessionList } from "../CookSessionList";
import { useGo } from "./address";
import { Old } from "./Old";
import { useVisit } from "./visit";

/** The cook session in the address, or without one those that can be resumed. */
export function Cooking() {
  const go = useGo();
  const { id } = useParams();
  const { keepAwake, update } = useVisit();
  const close = () => go("/recipes");
  return (
    <Old title="Cooking">
      {id ? (
        <CookSession
          key={id}
          id={id}
          keepAwake={keepAwake}
          onKeepAwake={(keep) => update({ keepAwake: keep })}
          onOpenRecipe={(recipe) => go("/recipes/" + recipe)}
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
