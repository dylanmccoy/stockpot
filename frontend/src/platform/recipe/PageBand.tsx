import { useEffect, useState, type ReactNode, type Ref } from "react";
import type { Recipe } from "../api";
import { DishDrawing } from "../dish/DishDrawing";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Problem } from "../parts/Section";
import { usePictureUrl } from "../StoredPicture";
import { usePanelRequest } from "../usePanelRequest";
import { nextScale, sameScale, servingsText } from "./servings";
import type { AmountsOnPage, Summary } from "./useAmounts";

/** The uploaded photo, or the drawing. Neither says more than the title, so both are silent. */
function Dish({ recipeId, summary }: { recipeId: string; summary: Summary }) {
  const { kind, version } = summary.picture;
  const { picture } = usePanelRequest();
  const [photo, setPhoto] = useState<Blob | null>(null);
  useEffect(() => {
    if (kind !== "photo") return;
    let current = true;
    picture(`/recipes/${encodeURIComponent(recipeId)}/picture/photo`).then(
      (image) => current && setPhoto(image),
      // The drawing stands in for a photo that did not come.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [picture, recipeId, kind, version]);
  const url = usePictureUrl(photo);
  return kind === "photo" && url ? (
    <img src={url} alt="" className="h-full w-full object-cover" />
  ) : (
    <DishDrawing words={summary.drawing} className="w-full max-w-none" />
  );
}

/** Changes the servings by one, or by half a batch when nobody said how many the recipe serves. */
function Servings({
  recipe,
  amounts: { asked, change },
}: {
  recipe: Recipe;
  amounts: Pick<AmountsOnPage, "asked" | "change">;
}) {
  const servings = recipe.document.servings ?? null;
  const button = (way: 1 | -1, sign: string, name: string) => {
    const next = nextScale(asked, servings, way);
    return (
      <Button
        look="bare"
        icon
        aria-label={name}
        disabled={!next || !!recipe.archived}
        // At the limit the focus stays, so the other button is one key away.
        focusableWhenDisabled
        onClick={() => next && change(next)}
      >
        {sign}
      </Button>
    );
  };
  const [count, ...unit] = servingsText(asked, servings).split(" ");
  return (
    <span className="flex items-center gap-1">
      {button(-1, "−", servings ? "Fewer servings" : "Fewer batches")}
      <span role="status">
        <b className="font-bold">{count}</b> {unit.join(" ")}
      </span>
      {button(1, "+", servings ? "More servings" : "More batches")}
    </span>
  );
}

/**
 * What the servings on the page have to do with the cook's plan and with what was asked for. It
 * stands beside the tabs, so that it moves nothing when it comes after the page.
 */
function About({
  recipe,
  amounts,
}: {
  recipe: Recipe;
  amounts: AmountsOnPage;
}) {
  const { shown, waiting, failed, plan, asked, change, retry } = amounts;
  const servings = recipe.document.servings ?? null;
  /** Why one of the two buttons cannot be pressed. An archived recipe says so itself. */
  const limit = recipe.archived
    ? null
    : !nextScale(asked, servings, -1)
      ? "is the least."
      : !nextScale(asked, servings, 1)
        ? "is the most."
        : null;
  const say = (scale: string) => servingsText(scale, servings);
  if (failed)
    return (
      <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1">
        <Problem>
          {failed.stale
            ? `Someone changed this recipe. This page still shows the earlier one, for ${say(shown.scale)}.`
            : `The amounts for ${say(failed.scale)} could not be worked out. They are still for ${say(shown.scale)}.`}
        </Problem>
        <Button onClick={retry}>
          {failed.stale ? "Load the latest recipe" : "Try again"}
        </Button>
      </div>
    );
  return (
    <p
      role="status"
      className={
        "flex-1 text-sm leading-snug " +
        (plan.stale && !waiting ? "basis-full" : "basis-32")
      }
    >
      {waiting ? (
        `Amounts are still for ${say(shown.scale)}`
      ) : plan.stale ? (
        "Your saved plan is for an earlier revision, so amounts show the recipe as written."
      ) : plan.failed ? (
        "Your cooking plan could not load."
      ) : plan.followed ? (
        <>
          From your cooking plan.{" "}
          <Button look="inline" onClick={() => change("1")}>
            Back to {say("1")}
          </Button>
        </>
      ) : (
        !!plan.cook?.version &&
        !sameScale(plan.scale, asked) &&
        `Your cooking plan is for ${say(plan.scale)}`
      )}
      {!waiting && limit && (
        <span className="block text-quiet">
          {say(asked)} {limit}
        </span>
      )}
    </p>
  );
}

/** The top of the recipe page: what it is, Cook, the servings, the menu and the two views. */
export function PageBand({
  recipe,
  amounts,
  opening,
  kitchen,
  titleRef,
  menu,
  views,
  onCook,
}: {
  recipe: Recipe;
  amounts: AmountsOnPage;
  /** Nothing can be pressed yet, so what comes in may still move the page. */
  opening: boolean;
  /** Kitchen view keeps the title, the servings and the views. */
  kitchen: boolean;
  titleRef?: Ref<HTMLHeadingElement>;
  menu: ReactNode;
  /** The tabs. */
  views: ReactNode;
  onCook: () => void;
}) {
  const { summary } = amounts.shown;
  // A photo is taller than a drawing. One that is known late gets the room of a drawing.
  const [drawn, setDrawn] = useState(true);
  const now = summary?.picture.kind !== "photo";
  if (now !== drawn && (opening || now)) setDrawn(now);
  return (
    <Band
      title={recipe.document.title}
      titleRef={titleRef}
      drawn={drawn}
      picture={
        kitchen ? undefined : summary ? (
          <Dish recipeId={recipe.id} summary={summary} />
        ) : (
          <span />
        )
      }
    >
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {!kitchen && (
            <Button look="main" disabled={!!recipe.archived} onClick={onCook}>
              Cook
            </Button>
          )}
          <Servings recipe={recipe} amounts={amounts} />
          {!kitchen && menu}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {views}
          <About recipe={recipe} amounts={amounts} />
        </div>
      </div>
    </Band>
  );
}
