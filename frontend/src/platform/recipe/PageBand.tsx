import { useState, type ReactNode, type Ref } from "react";
import type { Recipe } from "../api";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Problem } from "../parts/Section";
import { useTurned } from "../useTurned";
import { DishPicture, type Picture } from "./picture/DishPicture";
import { besideText, type Beside } from "./plan/cookBeside";
import { nextScale, sameScale, servingsText } from "./servings";
import { STALE_PLAN, type AmountsOnPage, type Summary } from "./useAmounts";

const SERVINGS = "recipe-servings";
/** Where the servings are changed, to put the focus there. */
export const servingsPlace = () =>
  document.querySelector<HTMLElement>(`#${SERVINGS} button`);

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
    <span id={SERVINGS} className="flex items-center gap-1">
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
  cook,
  unsaved,
}: {
  recipe: Recipe;
  amounts: AmountsOnPage;
  cook: CookState;
  unsaved: boolean;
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
  const planFor = (scale: string) => (
    <>
      Your cooking plan is for {say(scale)}.{" "}
      <Button look="inline" onClick={() => change(scale)}>
        Show {say(scale)}
      </Button>
    </>
  );
  const used = cook.cooking ? (
    <>
      <span className="block">{COOK_KEEPS}</span>
      {cook.unread && <span className="block font-semibold">{NOT_READ}</span>}
      {cook.beside && (
        <span className="block font-semibold">{besideText(cook.beside)}</span>
      )}
    </>
  ) : (
    unsaved && <span className="block font-semibold">{NOT_SAVED}</span>
  );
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
        {used && <p className="text-sm leading-snug">{used}</p>}
      </div>
    );
  return (
    <p
      role="status"
      className={
        "flex-1 text-sm leading-snug " +
        ((plan.stale && !waiting) || used ? "basis-full" : "basis-32")
      }
    >
      {waiting ? (
        `Amounts are still for ${say(shown.scale)}`
      ) : cook.scale !== null ? (
        sameScale(cook.scale, asked) ? (
          cook.planned ? (
            planFor(cook.planned)
          ) : (
            cook.why
          )
        ) : (
          <>
            You are cooking for {say(cook.scale)}.{" "}
            <Button look="inline" onClick={() => change(cook.scale!)}>
              Back to {say(cook.scale)}
            </Button>
          </>
        )
      ) : plan.stale ? (
        STALE_PLAN
      ) : plan.failed ? (
        "Your cooking plan could not load. Cook uses what you saved last."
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
        planFor(plan.scale)
      )}
      {used}
      {!waiting && limit && (
        <span className="block text-quiet">
          {say(asked)} {limit}
        </span>
      )}
    </p>
  );
}

/** What was chosen cannot change once it cooks (U11A). The section where it is chosen says so too. */
export const COOK_KEEPS =
  "This cook keeps its choices. Amounts can be changed at Finish";
const NOT_READ =
  "What this cook uses is not loaded yet, so the amounts here can differ.";
const NOT_SAVED = "Your changes are not saved, so Cook does not use them";

/** What the household cooks of this recipe. */
export type CookState = {
  cooking: boolean;
  /** The size it is cooked at. Null while nothing cooks, or when that follows an earlier recipe. */
  scale: string | null;
  /** The servings of a plan that came after the cook had started without it. */
  planned: string | null;
  /** Why it is cooked for servings that nobody picked on this page. */
  why: string | null;
  /** The press on Cook is on its way, or waits for the plan. */
  starting: boolean;
  /** Nobody could read yet what the cook uses, so the page works it out like any other. */
  unread: boolean;
  /** How the cook differs from what this person saved for the recipe. */
  beside: Beside;
};

/** A picture that the cook just saved here. It counts until the page has read what is there now. */
export type SavedPicture = {
  picture: Picture;
  /** What the page showed before, which is out of date. */
  over: Summary | null;
  /** The sheet was open until now, so the picture may take the room it needs as that closes. */
  inSheet: boolean;
};

/** The top of the recipe page: what it is, Cook, the servings, the menu and the two views. */
export function PageBand({
  recipe,
  amounts,
  opening,
  kitchen,
  titleRef,
  saved,
  menu,
  views,
  cook,
  unsaved,
  onCook,
  onFinish,
}: {
  recipe: Recipe;
  amounts: AmountsOnPage;
  cook: CookState;
  /** This person changed what the recipe uses and did not save it. */
  unsaved: boolean;
  /** Nothing can be pressed yet, so what comes in may still move the page. */
  opening: boolean;
  /** Kitchen view keeps the title, the servings and the views. */
  kitchen: boolean;
  titleRef?: Ref<HTMLHeadingElement>;
  saved: SavedPicture | null;
  menu: ReactNode;
  /** The tabs. */
  views: ReactNode;
  onCook: () => void;
  /** Opens the form that records the cook. */
  onFinish: () => void;
}) {
  const { summary } = amounts.shown;
  const { cooking } = cook;
  // While the page opens nobody can press it, so then it only finds out what it is.
  const justTurned = useTurned(cooking ? "finish" : "cook", opening);
  // Once the page has read what is there, a save counts no more, also when a later read fails.
  const [passed, setPassed] = useState<SavedPicture | null>(null);
  const old =
    !saved || saved === passed || (!!summary && summary !== saved.over);
  if (old && saved !== passed) setPassed(saved);
  const latest = old ? null : saved;
  const picture = latest?.picture ?? summary?.picture;
  // After a picked one is replaced, the page has to read what the app draws instead.
  const known =
    latest && summary?.picture.kind === "drawing"
      ? undefined
      : summary?.drawing;
  const drawing = latest?.picture.drawing ?? known;
  // A photo is taller than a drawing. One that is known late gets the room of a drawing, so that
  // it moves nothing. Only a save by the cook gives the other room later.
  const photo = picture?.kind === "photo";
  const [drawn, setDrawn] = useState(true);
  const [counted, setCounted] = useState(saved);
  if (saved !== counted) {
    setCounted(saved);
    if (saved?.inSheet) setDrawn(!photo);
  } else if (opening && picture && drawn === photo) setDrawn(!photo);
  return (
    <Band
      title={recipe.document.title}
      titleRef={titleRef}
      drawn={drawn}
      whole={photo}
      picture={
        kitchen ? undefined : picture ? (
          <DishPicture
            recipeId={recipe.id}
            wide={!drawn}
            {...{ picture, drawing }}
          />
        ) : (
          <span />
        )
      }
    >
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {!kitchen && (
            <Button
              look="main"
              disabled={!!recipe.archived && !cooking}
              busy={!cooking && cook.starting && "Starting…"}
              onClick={() => {
                if (justTurned()) return;
                if (cooking) onFinish();
                else onCook();
              }}
            >
              {cooking ? "Finish" : "Cook"}
            </Button>
          )}
          <Servings recipe={recipe} amounts={amounts} />
          {!kitchen && menu}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {views}
          <About
            recipe={recipe}
            amounts={amounts}
            cook={cook}
            unsaved={unsaved}
          />
        </div>
      </div>
    </Band>
  );
}
