import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  RequestError,
  withFacts,
  type Body,
  type Recipe,
  type Reply,
} from "../api";
import { ChoicePicker } from "../ChoicePicker";
import type { Interpretation } from "../IngredientReview";
import { requestedOf, reviewed, withFood, type Picked } from "../lineFood";
import { useLoad } from "../pages/useLoad";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { Problem } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { Doubt } from "../recipe/line/Question";
import type { Doubts, LineFoods } from "../recipe/line/useLineFood";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import type { Place } from "./openLines";

type Opened = {
  recipe: Recipe;
  /** What the line says, with a choice at the place that still has no food. */
  reading: Interpretation;
};
type Read = ReturnType<typeof usePanelRequest>["read"];

const GONE = "gone";

/**
 * The newest revision of the recipe, with the reading of the line. It is `GONE` if the line is, or
 * has other words, or has its food by now. The list that led here can be older than the recipe.
 */
async function openPlace(read: Read, { recipe: { id }, ...place }: Place) {
  let recipe: Recipe | null;
  try {
    recipe = await read<Recipe>("/recipes/" + encodeURIComponent(id));
  } catch (e) {
    if (e instanceof RequestError && e.status === 404) return GONE;
    throw e;
  }
  if (!recipe) return null;
  const line = recipe.document.ingredients.find((l) => l.id === place.line.id);
  if (recipe.archived || line?.text !== place.line.text || line.unresolved)
    return GONE;
  const reading =
    line.interpretation ??
    (await read<Interpretation>("/ingredients/interpret", { text: line.text }));
  if (!reading) return null;
  const choice = reading.requirements[place.requirement]?.choices[place.choice];
  return reading.needs_review ||
    (reading.source_text && reading.source_text !== line.text) ||
    choice?.food !== place.food ||
    choice.food_id
    ? GONE
    : { recipe, reading };
}

/** The recipe with this substitute at the place, and nothing else changed. */
function withPicked({ recipe, reading }: Opened, place: Place, picked: Picked) {
  const document = withFacts(recipe.document);
  const interpretation = reviewed(
    {
      ...reading,
      requirements: reading.requirements.map((need, r) =>
        r !== place.requirement
          ? need
          : {
              ...need,
              choices: need.choices.map((choice, c) =>
                c === place.choice ? withFood(choice, picked).choice : choice,
              ),
            },
      ),
    },
    place.line.text,
  );
  return {
    ...document,
    ingredients: document.ingredients.map((line) =>
      line.id === place.line.id ? { ...line, interpretation } : line,
    ),
  };
}

/** Chooses the food for one place in a recipe and saves it there. Give each place its own `key`. */
export function LineChoice({
  place,
  onChanged,
  onSaved,
}: {
  place: Place;
  /** The list is out of date. It can be called after this was closed. */
  onChanged: () => void;
  onSaved: (food: string) => void;
}) {
  const { read, write, run, busy, error } = usePanelRequest();
  const {
    state,
    data,
    error: failure,
    again,
    set,
  } = useLoad<Opened | typeof GONE>((read) => openPlace(read, place));
  const [picked, setPicked] = useState<Picked | null>(null);
  /** Someone saved the recipe after it was read here. */
  const outdated = useRef(false);
  /** The food of a save that got no answer. The server may have it although nothing said so. */
  const [unsure, setUnsure] = useState("");
  /** What the server asks before it saves this food. Pressing Save again says yes to it. */
  const [doubts, setDoubts] = useState<Doubts | null>(null);
  const { title, id } = place.recipe;
  const address = "/recipes/" + encodeURIComponent(id);
  const gone = data === GONE;
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    if (gone) changed.current();
  }, [gone]);

  /** A substitute brings another amount, which only the whole recipe can hold. */
  async function substitute(opened: Opened, chosen: Picked) {
    const found = await read<LineFoods>(
      `${address}/line-food?ingredient_id=${encodeURIComponent(place.line.id)}`,
    );
    if (!found) return null;
    const unread = found.choices.find(
      ({ requirement, choice }) =>
        requirement === place.requirement && choice === place.choice,
    )?.unread_amount;
    if (unread)
      throw new RequestError(
        `“${unread}” is not an amount Stockpot can read, so nobody can say how much ${chosen.food.name} stands for it. Nothing was saved. Choose another food, or settle the amount in the recipe.`,
        422,
      );
    return write<Recipe>(
      address,
      "PUT",
      {
        base_revision: opened.recipe.revision_id,
        document: withPicked(opened, place, chosen),
      },
      () => changed.current(),
    );
  }

  const send = (opened: Opened, chosen: Picked, looked: Doubts | null) =>
    chosen.factor
      ? substitute(opened, chosen)
      : write<Reply<"RevisedRecipe">>(
          address + "/line-food",
          "POST",
          {
            base_revision: opened.recipe.revision_id,
            ingredient_id: place.line.id,
            requirement: place.requirement,
            choice: place.choice,
            food_id: chosen.food.id,
            // Only what was on screen is answered.
            reviewed_line: !!looked && (looked.unsure || !!looked.conflict),
            reviewed_amount: !!looked?.unread_amount,
          } satisfies Omit<Body<"SaveFood">, "operation_id">,
          () => changed.current(),
        );

  const save = (chosen: Picked, asked: Doubts | null) =>
    run(async () => {
      let looked = asked;
      let opened = data;
      if (outdated.current) {
        // Their change stays: the food goes into what they saved.
        opened = await openPlace(read, place);
        if (!opened) return;
        set(opened);
        outdated.current = false;
        // The questions were about the recipe as it was.
        looked = null;
        setDoubts(null);
      }
      if (!opened || opened === GONE) return;
      try {
        if (await send(opened, chosen, looked)) onSaved(chosen.food.name);
      } catch (e) {
        if (!isFinal(e)) {
          setUnsure(chosen.food.name);
          throw new Error(
            `No answer came, so ${chosen.food.name} may be saved already. Save it again to be sure.`,
          );
        }
        const why = whyRefused(e);
        if (why?.code === "review_required") {
          const { conflict = null, unsure = false, unread_amount = null } = why;
          return setDoubts({ conflict, unsure, unread_amount });
        }
        if (why?.code !== "recipe_changed") throw e;
        outdated.current = true;
        if (unsure)
          throw new Error(
            `${title} has changed. Your choice of ${unsure} may have been saved, although no answer came. Save again to add ${chosen.food.name} if the food is still open.`,
          );
        throw new Error(
          `Someone else changed ${title} in the meantime, so nothing was saved. Save again to add ${chosen.food.name} to the recipe as it is now.`,
        );
      }
    });

  const choice =
    data && data !== GONE
      ? data.reading.requirements[place.requirement].choices[place.choice]
      : null;
  return (
    <div className="grid gap-4">
      <Card className="grid justify-items-start gap-1 p-4">
        <b className="font-bold">{title}</b>
        <p>{place.line.text}</p>
        <Link
          to={"/recipes/" + encodeURIComponent(id)}
          className={buttonLook()}
        >
          Open recipe
        </Link>
      </Card>
      {state === "loading" && <Loading words="Loading this ingredient…" />}
      {failure && (
        <Failed
          title="This ingredient could not load."
          onRetry={() => void again()}
        >
          <p>{failure}</p>
        </Failed>
      )}
      {gone && (
        <p role="status">
          This ingredient was changed in the meantime or has its food already.{" "}
          {unsure
            ? `Your choice of ${unsure} may have been saved, although no answer came. Open the recipe to see its food.`
            : "Nothing was saved."}
        </p>
      )}
      {choice && picked && (
        <Card tone="notice" className="grid justify-items-start gap-3 p-4">
          <p>
            <b className="font-bold">{picked.food.name}</b> for “{place.food}”
          </p>
          {doubts && (
            <div role="status" className="grid gap-3">
              <p>{picked.food.name} is not saved yet.</p>
              <Doubt {...doubts} />
            </div>
          )}
          {error && <Problem>{error}</Problem>}
          <div className="flex flex-wrap gap-2">
            <Button
              // The button that chose the food is gone.
              autoFocus
              look="main"
              busy={busy && "Saving…"}
              onClick={() => void save(picked, doubts)}
            >
              Save {picked.food.name}
            </Button>
            {!busy && (
              <Button
                onClick={() => {
                  setPicked(null);
                  setDoubts(null);
                }}
              >
                Choose another food
              </Button>
            )}
          </div>
        </Card>
      )}
      {choice && !picked && (
        <ChoicePicker
          atOnce
          initial={place.food}
          amount={requestedOf(choice).amount}
          onSelect={(chosen) => {
            setPicked(chosen);
            void save(chosen, null);
          }}
        />
      )}
    </div>
  );
}
