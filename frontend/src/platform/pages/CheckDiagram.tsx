import { useParams } from "react-router-dom";
import type { Recipe } from "../api";
import { DiagramCheck } from "../diagramCheck/DiagramCheck";
import { pathOf, type Review } from "../diagramCheck/review";
import { useCheck } from "../diagramCheck/useCheck";
import { useMode } from "../mode";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Failed, Loading } from "../parts/States";
import { say } from "../parts/Toast";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useGo, useInside, usePageTitle } from "./address";
import { NotFound } from "./NotFound";
import { useRecipe } from "./Recipe";
import { useLoad } from "./useLoad";
import { useVisit } from "./visit";

/** A suggested diagram of the recipe in the address, for someone to check. */
export function CheckDiagram() {
  const { draft = "" } = useParams();
  return <Open key={draft} id={draft} />;
}

function Open({ id }: { id: string }) {
  useDeviceTheme();
  usePageTitle("Check a diagram");
  const { recipe } = useRecipe();
  const { leave } = useInside();
  const { state, data, error, again } = useLoad((read) =>
    read<Review>(pathOf(encodeURIComponent(id))),
  );
  if (state === "missing" || (data && data.recipe_id !== recipe.id))
    return <NotFound />;
  return (
    <main data-ui>
      <Band title="Check the diagram" over={recipe.document.title}>
        <div className="md:justify-self-end">
          <Button onClick={() => leave("/recipes/" + recipe.id)}>
            Back to the recipe
          </Button>
        </div>
      </Band>
      {data ? (
        <Checking first={data} recipe={recipe} />
      ) : (
        <div className="mx-auto max-w-page px-4 py-5 md:px-6">
          {state === "failed" ? (
            <Failed
              title="The diagram could not be loaded"
              onRetry={() => void again()}
            >
              <p>{error}</p>
            </Failed>
          ) : (
            <Loading words="Loading the diagram…" />
          )}
        </div>
      )}
    </main>
  );
}

function Checking({ first, recipe }: { first: Review; recipe: Recipe }) {
  const check = useCheck(first);
  const { dev } = useMode();
  const { reload } = useRecipe();
  const { leave, enter } = useInside();
  const go = useGo();
  const { diagramOf } = useVisit();
  const address = "/recipes/" + recipe.id;
  return (
    <>
      <DiagramCheck
        check={check}
        recipe={recipe}
        onAccepted={async () => {
          await reload();
          diagramOf.current = recipe.id;
          leave(address);
          say("The diagram is saved");
        }}
        onRejected={() => {
          leave(address);
          say("The diagram was rejected");
        }}
        onTransferred={(draft) => {
          void reload();
          go(`${address}/diagram/${draft.id}`, { replace: true });
        }}
      />
      {dev && (
        <div className="mx-auto max-w-page px-4 pb-5 md:px-6">
          <Button onClick={() => enter(address + "/convert")}>
            Open the full review
          </Button>
        </div>
      )}
    </>
  );
}
