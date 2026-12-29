import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Line, Recipe } from "../../api";
import { FoodPicker } from "../../Catalog";
import { Button, buttonLook } from "../../parts/Button";
import { More } from "../../parts/More";
import { Tag } from "../../parts/Tag";
import { AskLocalAi } from "./AskLocalAi";
import { Question } from "./Question";
import {
  samePlace,
  type LineChoice,
  type LineFoods,
  type LineFoodState,
} from "./useLineFood";
import { useRanking } from "./useRanking";
import { focusInView } from "../../steadyPage";

const GROUPS = [
  ["exact", "The same food"],
  ["satisfies", "More specific foods"],
  ["similar", "Foods with a similar name"],
] as const;
type Offered = LineChoice["candidates"][number];

const label = ({ name, form }: Pick<Offered, "name" | "form">) =>
  name + (form ? ` (${form})` : "");
const ordinal = (rank: number) =>
  "Ranked " +
  rank +
  (["st", "nd", "rd"][((((rank + 90) % 100) - 10) % 10) - 1] ?? "th");

/** Which food one part of a line is, and the foods it can be. One press saves one. */
export function FoodChoice({
  recipe,
  line,
  choice,
  found,
  foods,
  named,
  fixed,
  offline,
  onEdit,
}: {
  recipe: Recipe;
  line: Line;
  choice: LineChoice;
  found: LineFoods;
  foods: LineFoodState;
  /** The line has other foods too, so this says which one it is about. */
  named: boolean;
  /** Kitchen view and an archived recipe only show it. */
  fixed: boolean;
  offline: boolean;
  onEdit: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const toHeading = () => focusInView(heading.current);
  const [changing, setChanging] = useState(false);
  const [searching, setSearching] = useState(false);
  const { picked, trouble, busy } = foods;
  const chosen = picked && samePlace(picked, choice) ? picked : null;
  const place = { requirement: choice.requirement, choice: choice.choice };
  const { food } = choice;
  return (
    <div className="grid gap-3">
      <h4
        ref={heading}
        tabIndex={-1}
        className={named ? "font-semibold" : "sr-only"}
      >
        {choice.wanted}
      </h4>
      {food && (
        <div className="flex flex-wrap items-center gap-x-3">
          <Link
            to={"/foods/" + encodeURIComponent(food.id)}
            className={buttonLook({ look: "link" })}
          >
            {food.name}
          </Link>
          {!fixed && !changing && !chosen && (
            <Button
              aria-label={`Change food: ${food.name} for ${line.text}`}
              onClick={() => {
                setChanging(true);
                toHeading();
              }}
            >
              Change food
            </Button>
          )}
        </div>
      )}
      {!food && fixed && <p className="text-quiet">No food is chosen yet.</p>}
      {chosen && (trouble || chosen.searched) ? (
        <Question
          picked={chosen}
          trouble={trouble}
          busy={busy}
          offline={offline}
          onSave={foods.confirm}
          onCancel={() => {
            foods.cancel();
            toHeading();
          }}
          onEdit={onEdit}
        />
      ) : (
        !fixed &&
        (!food || changing) && (
          <Offers
            {...{ recipe, line, choice, found, foods, offline, onEdit }}
            saving={chosen?.food_id ?? null}
            searching={searching}
            onSearch={() => setSearching(true)}
            onPick={(id, name, searched) => {
              // Pressing the food that the line has already goes back to it, unless saving it settles something.
              if (
                id === food?.id &&
                !line.interpretation?.automatic &&
                !found.unsure
              )
                setChanging(false);
              else foods.pick({ ...place, food_id: id, name, searched });
              if (id === food?.id) toHeading();
            }}
            onGone={toHeading}
          />
        )
      )}
      {changing && !chosen && (
        <Button
          look="bare"
          className="justify-self-start"
          onClick={() => {
            setChanging(false);
            toHeading();
          }}
        >
          Keep {food?.name}
        </Button>
      )}
    </div>
  );
}

/** The foods that the words of the line can mean, then every other way to find one. */
function Offers({
  recipe,
  line,
  choice,
  found,
  foods,
  offline,
  saving,
  searching,
  onSearch,
  onPick,
  onEdit,
  onGone,
}: {
  recipe: Recipe;
  line: Line;
  choice: LineChoice;
  found: LineFoods;
  foods: LineFoodState;
  offline: boolean;
  /** The food that is being saved. */
  saving: string | null;
  searching: boolean;
  onSearch: () => void;
  onPick: (id: string, name: string, searched?: boolean) => void;
  onEdit: () => void;
  onGone: () => void;
}) {
  const ranking = useRanking({ recipe, lineId: line.id!, choice, foods });
  const result = ranking.view?.ranking?.result;
  const ranked = result?.decision === "ranked" ? (result.food_ids ?? []) : [];
  const { busy } = foods;
  return (
    <>
      {!choice.candidates.length && (
        <p>Stockpot found no food for “{choice.wanted}”.</p>
      )}
      {GROUPS.map(([match, title]) => {
        const some = choice.candidates.filter((each) => each.match === match);
        return (
          some.length > 0 && (
            <div key={match} className="grid gap-2">
              <p className="text-sm text-quiet">{title}</p>
              <ul className="grid gap-2">
                {some.map((each) => (
                  <li
                    key={each.food_id}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <Button
                      busy={
                        busy &&
                        saving === each.food_id &&
                        `Saving ${each.name}…`
                      }
                      disabled={busy || offline}
                      focusableWhenDisabled={busy}
                      aria-label={
                        busy && saving === each.food_id
                          ? undefined
                          : `Choose ${label(each)} for ${line.text}`
                      }
                      onClick={() => onPick(each.food_id, each.name)}
                    >
                      {label(each)}
                    </Button>
                    {each.food_id === choice.food?.id && <Tag>Chosen</Tag>}
                    {ranked.includes(each.food_id) && (
                      <Tag>{ordinal(ranked.indexOf(each.food_id) + 1)}</Tag>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )
        );
      })}
      {choice.substitutes.length > 0 && (
        <div className="grid gap-2">
          <p className="text-sm text-quiet">
            Used instead of it. The amount can change too, so this is done in
            the editor.
          </p>
          <ul className="grid gap-2">
            {choice.substitutes.map((each) => (
              <li
                key={each.food_id}
                className="flex flex-wrap items-center gap-x-3"
              >
                <span>
                  {label(each)}, {each.quantity_factor} {each.substitute_unit}{" "}
                  for each {each.requested_unit}
                </span>
                <Button
                  aria-label={`Review in the ingredient editor: ${each.name} as a substitute for ${line.text}`}
                  onClick={onEdit}
                >
                  Review in the ingredient editor
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {searching ? (
        <FoodPicker
          atOnce
          initial={choice.wanted}
          subject={line.text}
          onSelect={(picked) =>
            picked.relationship?.kind === "substitute"
              ? onEdit()
              : onPick(picked.id, picked.name, true)
          }
        />
      ) : (
        <Button
          className="justify-self-start"
          aria-label={"Search all foods for " + choice.wanted}
          onClick={() => {
            onSearch();
            onGone();
          }}
        >
          Search all foods
        </Button>
      )}
      <AskLocalAi
        text={line.text}
        ranking={ranking}
        offered={choice.can_rank}
        alive={found.worker.alive}
        onGone={onGone}
      />
      {choice.excluded.length > 0 && (
        <More title="Not suitable">
          <ul className="grid gap-1">
            {choice.excluded.map((each) => (
              <li key={each.food_id}>
                {label(each)}. {each.message}
              </li>
            ))}
          </ul>
        </More>
      )}
    </>
  );
}
