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
import { focusInView } from "../steadyPage";
import { amountWords } from "./amountWords";
import type { PlannedLines } from "./lineTotal";
import { FoodChoice } from "./line/FoodChoice";
import { HowWorkedOut } from "./line/HowWorkedOut";
import { InYourKitchen } from "./line/InYourKitchen";
import { Later } from "./line/Later";
import { LineAmounts } from "./line/LineAmounts";
import { Part } from "./line/Part";
import { useLineAmounts } from "./line/useLineAmounts";
import { useLineFood, type LineFoodState } from "./line/useLineFood";
import type { Settling } from "./line/useSettling";
import { leadsTo, WhyUnsure, type Ways } from "./line/WhyUnsure";
import type { Reason } from "./marks";
import { howRead, quoted } from "./readLine";
import type { ToolName } from "./RecipeTools";
import { servingsText } from "./servings";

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
  /** Why “Not sure” stands beside the line. Empty when it does not. */
  reasons: Reason[];
  settling: Settling;
  /** Closes the sheet and opens a tool of the recipe, or goes to its servings. */
  onLeave: (to: ToolName | "servings") => void;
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
  reasons,
  settling,
  onLeave,
}: Props) {
  const online = useOnline();
  const foods = useLineFood({
    ...{ recipe, line, onChange },
    stock: settling.changes,
  });
  const whichFood = useRef<HTMLHeadingElement>(null);
  const kitchen = useRef<HTMLHeadingElement>(null);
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
  const read = howRead(line, found?.choices, fixed);
  const unread = read || found?.problem || "";
  /** The list of reasons says it. */
  const told = reasons.some(
    ({ cause }) => cause === "unread_line" || cause === "remark",
  );
  const problem = told ? "" : read;
  // What is wrong with a line that nobody had read shows once its foods were looked up.
  const why = reasons.filter(
    ({ cause }) => cause !== "unread_line" || unread || found || failed,
  );
  const edit = () => onEdit(recipe.document.ingredients.indexOf(line));
  const ways: Ways = {
    review: { name: "Review ingredient", press: edit },
    foods: {
      name: "Which food",
      press: () => focusInView(whichFood.current),
    },
    units: { name: "Units and measurements", press: () => onLeave("units") },
    cook: { name: "Change what I use", press: () => onLeave("cook") },
    servings: { name: "Other servings", press: () => onLeave("servings") },
  };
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
            {!fixed &&
              (reasons.length
                ? " A food and what there is of it can be saved once there is a connection."
                : " A food can be saved once there is a connection.")}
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
      <Part title="Which food" headingRef={whichFood}>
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
        {found?.problem && !told && !problem && <p>{found.problem}</p>}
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
      {(found || why.length > 0) && (
        <InYourKitchen
          choices={found?.choices ?? null}
          unsure={why}
          headingRef={kitchen}
        >
          <WhyUnsure
            {...{ reasons: why, line, unread, fixed, ways, settling }}
            onFocusLost={() => focusInView(kitchen.current)}
          />
        </InYourKitchen>
      )}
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
      {!reading && (archived || !leadsTo(why, "review")) && (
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
