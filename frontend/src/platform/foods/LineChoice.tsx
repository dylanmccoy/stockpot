import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { RequestError, withFacts, type Recipe } from "../api";
import { ChoicePicker } from "../ChoicePicker";
import type { Interpretation } from "../IngredientReview";
import { requestedOf, reviewed, withFood, type Picked } from "../lineFood";
import { useLoad } from "../pages/useLoad";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { Problem } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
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

/** The recipe with this food at the place, and nothing else changed. */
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
  const { title, id } = place.recipe;
  const gone = data === GONE;
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    if (gone) changed.current();
  }, [gone]);

  const save = (chosen: Picked) =>
    run(async () => {
      let opened = data;
      if (outdated.current) {
        // Their change stays: the food goes into what they saved.
        opened = await openPlace(read, place);
        if (!opened) return;
        set(opened);
        outdated.current = false;
      }
      if (!opened || opened === GONE) return;
      try {
        const saved = await write<Recipe>(
          "/recipes/" + encodeURIComponent(id),
          "PUT",
          {
            base_revision: opened.recipe.revision_id,
            document: withPicked(opened, place, chosen),
          },
          () => changed.current(),
        );
        if (saved) onSaved(chosen.food.name);
      } catch (e) {
        if (!isFinal(e)) {
          setUnsure(chosen.food.name);
          throw new Error(
            `No answer came, so ${chosen.food.name} may be saved already. Save it again to be sure.`,
          );
        }
        if (whyRefused(e)?.code !== "recipe_changed") throw e;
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
          {error && <Problem>{error}</Problem>}
          <div className="flex flex-wrap gap-2">
            <Button
              // The button that chose the food is gone.
              autoFocus
              look="main"
              busy={busy && "Saving…"}
              onClick={() => void save(picked)}
            >
              Save {picked.food.name}
            </Button>
            {!busy && (
              <Button onClick={() => setPicked(null)}>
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
            void save(chosen);
          }}
        />
      )}
    </div>
  );
}
