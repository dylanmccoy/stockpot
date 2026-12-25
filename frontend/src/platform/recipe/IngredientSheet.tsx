import { useEffect, useRef } from "react";
import type { Line, Recipe } from "../api";
import { EstimatePolicy } from "../EstimatePolicy";
import type { Interpretation } from "../IngredientReview";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Sheet } from "../parts/Dialog";
import { Problem } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { useOnline } from "../pages/useOnline";
import { SpanReviewPanel } from "../SpanReviewPanel";
import { amountWords } from "./amountWords";
import type { PlannedLines } from "./lineTotal";
import { FoodChoice } from "./line/FoodChoice";
import { HowWorkedOut } from "./line/HowWorkedOut";
import { InYourKitchen } from "./line/InYourKitchen";
import { Later } from "./line/Later";
import { LineAmounts } from "./line/LineAmounts";
import { Part } from "./line/Part";
import { useLineAmounts } from "./line/useLineAmounts";
import {
  useLineFood,
  type LineChoice,
  type LineFoodState,
} from "./line/useLineFood";
import { readBefore } from "./readLine";
import { servingsText } from "./servings";

const quoted = (parts: string[]) =>
  parts.map((words) => `“${words}”`).join(", ");

/**
 * What the server made of a line, in plain words. Nothing when it read all of it. A line without a
 * saved reading was read only now, for `choices`, or not at all.
 */
function howRead(
  line: Line,
  choices: LineChoice[] | undefined,
  /** Nothing can be changed here. */
  fixed: boolean,
) {
  const { interpretation: read, unresolved } = line;
  if (readBefore(line))
    return "This line changed after it was read, so its amounts may be wrong. Check it in the editor.";
  const known = !!read?.requirements.length;
  if (!known && !choices) return "";
  // Such as a line that someone left open when they checked an import.
  if (unresolved && (known || choices?.length))
    return (
      "Nobody was sure about this line, so it is not counted anywhere." +
      (fixed
        ? ""
        : " If it is right, choose its food here or say so in the editor.")
    );
  if (!known)
    return choices?.length
      ? "This line has no food yet, so Stockpot cannot tell whether you have it."
      : "Nobody could read an amount and a food in this line, so it is not counted anywhere.";
  if (read.unresolved.length)
    return `A part of this line is not counted: ${quoted(read.unresolved)}.`;
  return "";
}

/** A reading of the line in words, such as “1 onion, chop or 2 shallots”. */
const readingWords = (reading: Interpretation) =>
  reading.requirements
    .map(
      ({ choices, optional }) =>
        choices
          .map(({ amount, food, preparation }) =>
            [
              [amountWords(amount), food].filter(Boolean).join(" "),
              ...preparation,
            ].join(", "),
          )
          .join(" or ") + (optional ? " (optional)" : ""),
    )
    .join("; ");

type Props = {
  recipe: Recipe;
  line: Line;
  /** The line is no longer in the recipe. */
  gone: boolean;
  /** The page's own amounts, for the servings on it. Null shows the recipe as written. */
  plan: PlannedLines | null;
  scale: string;
  /** The page is still working out its amounts. */
  waiting: boolean;
  /** Leaves out what changes the recipe. */
  reading: boolean;
  /** The household cooks this recipe now. That cook keeps the recipe it started with. */
  cooking: boolean;
  /** Shows the recipe that a save here returned. */
  onChange: (recipe: Recipe) => void;
  /** Reads the recipe again. */
  onRefresh: () => void;
  /** Opens the editor at the line in this place. */
  onEdit: (place: number) => void;
};

/** Everything about one ingredient line: how much, which food it is and what there is of it. */
export function IngredientSheet({
  open,
  onClose,
  returnTo,
  ...about
}: Props & {
  open: boolean;
  onClose: () => void;
  returnTo: () => HTMLElement | null;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={about.line.text}
      returnTo={returnTo}
    >
      <AboutLine key={about.line.id} {...about} />
    </Sheet>
  );
}

/** What is in the sheet. It stays for a new revision, so a save can say here what became of it. */
function AboutLine({
  recipe,
  line,
  gone,
  plan,
  scale,
  waiting,
  reading,
  cooking,
  onChange,
  onRefresh,
  onEdit,
}: Props) {
  const online = useOnline();
  const foods = useLineFood({ recipe, line, onChange });
  const amounts = useLineAmounts({ recipe, line, plan, waiting });
  const { found, failed } = foods;
  /** The reading that goes in with the food, while nobody saved one. */
  const kept = found?.reading as Interpretation | null | undefined;
  /** Amounts that nobody could read, which a save leaves out. */
  const left = (found?.choices ?? []).flatMap(
    ({ unread_amount }) => unread_amount ?? [],
  );
  const archived = !!recipe.archived;
  const fixed = reading || archived;
  const problem = howRead(line, found?.choices, fixed);
  const edit = () => onEdit(recipe.document.ingredients.indexOf(line));
  if (gone)
    return (
      <p role="status">
        Someone took this ingredient out of the recipe in the meantime, so no
        food can be saved for it.
      </p>
    );
  return (
    <>
      {archived && <p>Unarchive the recipe first to change it.</p>}
      {!online && (
        <Card tone="notice" className="p-4">
          <p role="status">
            You are offline.
            {!fixed && " A food can be saved once there is a connection."}
          </p>
        </Card>
      )}
      {problem && <p>{problem}</p>}
      <LineAmounts
        line={line}
        amounts={amounts}
        servings={servingsText(scale, recipe.document.servings ?? null)}
        onRefresh={onRefresh}
      />
      <Part title="Which food">
        {/* Only this part. Finish reads the rules of the household under “More” as they are then. */}
        {cooking && !fixed && (
          <p>
            This recipe is cooking now. The cook that runs keeps the recipe it
            started with, so a food you choose here is for the next time.
          </p>
        )}
        <WhatHappened foods={foods} />
        {failed && (
          <Failed
            title="The foods of this line could not load."
            onRetry={() => void foods.load()}
          >
            <p>{failed}</p>
          </Failed>
        )}
        {!found && !failed && <Loading words="Looking up its food…" />}
        {found?.problem && !problem && <p>{found.problem}</p>}
        {found?.choices.map((choice) => (
          <FoodChoice
            key={[choice.requirement, choice.choice, choice.food?.id].join(":")}
            {...{ recipe, line, choice, found, foods, fixed }}
            named={found.choices.length > 1}
            offline={!online}
            onEdit={edit}
          />
        ))}
      </Part>
      {found && <InYourKitchen choices={found.choices} />}
      <Later title="More" className="border-t border-line pt-3">
        <Part title="How it was worked out">
          <HowWorkedOut line={line} amounts={amounts} />
        </Part>
        {kept && !fixed && (
          <Part title="What a save keeps">
            <p>
              Nobody has saved a reading of this line yet. Choosing a food saves
              this one: {readingWords(kept)}
            </p>
            {left.length > 0 && (
              // Another food of the line can be chosen first, and then it stays.
              <p>
                {quoted(left)} is left out once its own food is chosen, because
                Stockpot cannot read that amount.
              </p>
            )}
            {kept.unresolved.length > 0 && (
              <p>It does not count {quoted(kept.unresolved)}.</p>
            )}
          </Part>
        )}
        {!fixed && (
          <>
            <Part title="Check of the wording">
              <SpanReviewPanel
                recipe={recipe}
                line={line}
                onChange={onChange}
                onSaved={() => foods.say("Measurement saved.")}
                onRules={() => {
                  void foods.load();
                  void amounts.again();
                }}
              />
            </Part>
            <Part title="Estimates in this household">
              <EstimatePolicy />
            </Part>
          </>
        )}
      </Later>
      {!reading && (
        <Button
          className="justify-self-start self-start"
          disabled={archived}
          onClick={edit}
        >
          Review ingredient
        </Button>
      )}
    </>
  );
}

/** What became of the last press, with a way back. It takes the focus of the button that did it. */
function WhatHappened({ foods }: { foods: LineFoodState }) {
  const { saved, notice, undoError, busy, undo } = foods;
  const box = useRef<HTMLDivElement>(null);
  const words = notice || (saved && "Saved: " + saved.picked.name);
  useEffect(() => {
    if (saved || notice) box.current?.focus();
  }, [saved, notice]);
  return (
    <div role="status" ref={box} tabIndex={-1}>
      {words && (
        <Card
          tone={saved ? "good" : "notice"}
          className="flex flex-wrap items-center gap-3 p-4"
        >
          <p className="flex-1 font-bold">{words}</p>
          {saved && (
            <Button busy={busy && "Undoing…"} onClick={undo}>
              Undo
            </Button>
          )}
          {undoError && <Problem>{undoError}</Problem>}
        </Card>
      )}
    </div>
  );
}
