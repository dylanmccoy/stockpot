import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import type { Reply } from "../api";
import { DishDrawing } from "../dish/DishDrawing";
import { useLoad } from "../pages/useLoad";
import { useOnline } from "../pages/useOnline";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Chip, Chips } from "../parts/Chip";
import { Close, Sheet } from "../parts/Dialog";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { useSearch } from "../RecipeLibrary";
import { byTitle, minutesText } from "../recipes/words";
import {
  AMOUNT_NAMES,
  badAmount,
  changesOf,
  countedIn,
  firstAmount,
  inServings,
  sentAmount,
} from "./amounts";
import { addDays, dayName, isDay, onDay } from "./days";
import {
  adding,
  changing,
  newJob,
  NO_DISH,
  OFFLINE,
  placeOf,
  removing,
  whenText,
  type Choice,
  type Picked,
} from "./jobs";
import { usePlans } from "./Plans";
import {
  planWords,
  slotName,
  SLOTS,
  titled,
  type Plan,
  type Slot,
} from "./planWords";
import type { Dishes } from "./useWeek";

const FIRST = 20;
/** How long before a day a dish can have been cooked that is left over on it. */
const LEFT_DAYS = 6;

/** Picks what to plan, or changes a plan. All of it is kept until it is saved or closed. */
export function PlanSheet({
  dishes,
  today,
  plans,
  returnTo,
}: {
  dishes: Dishes;
  today: string;
  /** Every plan that this page knows, for the place of the one that changes. */
  plans: Plan[];
  returnTo: (choice: Choice) => HTMLElement | null;
}) {
  const { choice, setChoice } = usePlans();
  // It keeps its words while it closes.
  const [last, setLast] = useState(choice);
  if (choice && choice !== last) setLast(choice);
  const shown = choice ?? last;
  if (!shown) return null;
  return (
    <Sheet
      title={
        shown.mode === "edit"
          ? "Change " + shown.plan!.title
          : shown.mode === "swap"
            ? `Another dish for ${shown.plan!.title}`
            : isDay(shown.day)
              ? "Add to " + dayName(shown.day, today)
              : "Add a dish"
      }
      open={!!choice}
      onOpenChange={(open) => {
        if (!open) setChoice(null);
      }}
      returnTo={() => returnTo(shown)}
    >
      <Form key={shown.id} {...{ choice: shown, dishes, today, plans }} />
    </Sheet>
  );
}

function Form({
  choice,
  dishes,
  today,
  plans,
}: {
  choice: Choice;
  dishes: Dishes;
  today: string;
  plans: Plan[];
}) {
  const { jobs, ask, setChoice } = usePlans();
  const offline = !useOnline();
  const why = useId();
  const send = useRef<HTMLButtonElement>(null);
  const [told, setTold] = useState({ pick: "", amount: "", day: "" });
  const { mode, day, slot, kind, pick, amount, plan, problem } = choice;
  const change = (fields: Partial<Choice>) => {
    setTold({ pick: "", amount: "", day: "" });
    setChoice((now) => ({ ...now, ...fields }));
  };
  const saving = jobs.some(
    (job) => job.choice?.id === choice.id && job.state === "sending",
  );
  const { retryList } = dishes;
  const isDeleted = problem?.code === NO_DISH;
  // Or it would be offered again.
  useEffect(() => {
    if (isDeleted) void retryList();
  }, [isDeleted, retryList]);
  const servings = dishes.recipe(pick?.recipe_id ?? null)?.servings;
  // The recipe can be read, or change, while the sheet is open. A refusal can bring old servings back.
  const picked = pick?.servings;
  useEffect(() => {
    if (servings) setChoice((now) => inServings(now, servings));
  }, [servings, picked, setChoice]);
  const counted = countedIn(choice);
  // It only chooses the words. `mode` and `plan` say what is sent.
  const gone = problem?.code === "gone";
  const editing = mode === "edit";

  function save() {
    const wrong = {
      pick: pick ? "" : "Pick what to plan first.",
      amount: mode === "swap" || !pick ? "" : badAmount(amount, counted),
      day: isDay(day) ? "" : "Pick a day.",
    };
    setTold(wrong);
    if (!pick || wrong.amount || wrong.day) return;
    // The fields are off until the answer is in, and would drop the focus.
    send.current?.focus();
    const asked = { ...choice, problem: undefined };
    setChoice(asked);
    const when = whenText({ planned_on: day, slot }, today);
    const { recipe_id, meal_id, title } = pick;
    const isLeft = kind === "leftovers";
    if (editing) {
      const fields = changesOf(choice);
      if (!Object.keys(fields).length) return setChoice(null);
      const moved = "planned_on" in fields || "slot" in fields;
      return ask(
        newJob({
          ...{ act: "change", day: plan!.planned_on, choice: asked },
          said: moved
            ? `${title} is now ${when}`
            : `${title} is changed ${when}`,
          steps: [changing(plan!, fields, placeOf(plans, plan!))],
        }),
      );
    }
    const swaps = mode === "swap";
    const name = titled({
      title,
      scale: isLeft || swaps ? null : sentAmount(choice).scale!,
    });
    const step = adding(name, {
      ...{ planned_on: day, slot, recipe_id, meal_id },
      ...(swaps
        ? { kind: "cook", scale: "1", position: placeOf(plans, plan!) }
        : {
            kind: isLeft ? "leftovers" : "cook",
            ...sentAmount(choice),
            ...(isLeft && pick.from && { leftover_of_id: pick.from }),
          }),
    });
    ask(
      newJob({
        ...{ act: swaps ? "swap" : "add", day, choice: asked },
        said: swaps
          ? `Changed ${plan!.title} to ${name} ${when}`
          : `Planned ${isLeft ? "leftovers of " : ""}${name} ${when}`,
        steps: swaps ? [step, removing(plan!, placeOf(plans, plan!))] : [step],
      }),
    );
  }

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {problem && (
        <div className="grid gap-2">
          <Problem>{problem.words}</Problem>
          {problem.now && (
            <Card tone="notice" className="p-3">
              <p className="font-bold">As it is now</p>
              <p>
                {titled(problem.now)}, {problem.now.slot}{" "}
                {onDay(problem.now.planned_on, today)}
                {problem.now.kind === "leftovers" &&
                  ". " + planWords(problem.now)}
              </p>
              <p className="text-sm">
                Save again to change it to what you picked.
              </p>
            </Card>
          )}
          {isDeleted && <p>Pick another dish.</p>}
          {gone && pick && <p>You can plan it anew, as you picked it here.</p>}
          {problem.code === "recipe_archived" && pick?.recipe_id && (
            <Link
              to={"/recipes/" + pick.recipe_id}
              className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4"
            >
              Open {pick.title} to unarchive it
            </Link>
          )}
        </div>
      )}
      <fieldset disabled={saving} className="grid min-w-0 gap-4">
        {mode === "edit" ? null : pick ? (
          <div className="grid gap-1">
            <p className="font-semibold">
              {kind === "leftovers" ? "Leftovers of" : "Dish"}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-lg font-bold wrap-anywhere">{pick.title}</p>
              <Button
                look="link"
                onClick={() => change({ pick: null, problem: undefined })}
              >
                Pick another
              </Button>
            </div>
          </div>
        ) : (
          <Finder
            {...{ choice, dishes, today }}
            error={told.pick}
            onKind={(kind) => change({ kind })}
            onPick={(pick) =>
              change({ pick, amount: firstAmount(kind, pick.servings) })
            }
          />
        )}
        {mode !== "swap" && (
          <>
            <Input
              label="Day"
              type="date"
              value={day}
              hint={isDay(day) ? dayName(day, today) : undefined}
              error={told.day}
              onChange={(e) => change({ day: e.target.value })}
            />
            <div className="grid gap-1">
              <p className="font-semibold">Meal</p>
              <Chips label="Meal" className="flex-wrap">
                {SLOTS.map((each: Slot) => (
                  <Chip
                    key={each}
                    chosen={slot === each}
                    onClick={() => change({ slot: each })}
                  >
                    {slotName(each)}
                  </Chip>
                ))}
              </Chips>
            </div>
            {pick && (
              <Input
                label={AMOUNT_NAMES[counted]}
                inputMode={counted === "portions" ? "numeric" : "text"}
                maxLength={20}
                value={amount}
                error={told.amount}
                onChange={(e) => change({ amount: e.target.value })}
              />
            )}
          </>
        )}
      </fieldset>
      {offline && (
        <p id={why} className="text-sm text-quiet">
          {OFFLINE}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Close>
          <Button>Cancel</Button>
        </Close>
        <Button
          ref={send}
          type="submit"
          look="main"
          disabled={offline}
          focusableWhenDisabled
          aria-describedby={offline ? why : undefined}
          busy={saving && "Saving…"}
        >
          {editing ? "Save" : mode === "swap" ? "Change dish" : "Plan it"}
        </Button>
      </div>
    </form>
  );
}

const KINDS: Array<[Choice["kind"], string]> = [
  ["recipe", "Recipe"],
  ["meal", "Saved meal"],
  ["leftovers", "Leftovers"],
];
type Found = { key: string; pick: Picked; line: string; drawing?: ReactNode };

/** Finds a recipe, a saved meal, or what is left over of one. */
function Finder({
  choice: { kind, day, mode },
  dishes,
  today,
  error,
  onKind,
  onPick,
}: {
  choice: Choice;
  dishes: Dishes;
  today: string;
  error: string;
  onKind: (kind: Choice["kind"]) => void;
  onPick: (pick: Picked) => void;
}) {
  const [typed, setTyped] = useState("");
  const matches = useSearch(typed);
  const isLeft = kind === "leftovers";
  const meals = useLoad((read) => read<Reply<"MealList">>("/meals"));
  // What is cooked before it is most likely what is left over.
  const first = isDay(day) ? addDays(day, -LEFT_DAYS) : "";
  const cooked = useLoad(
    async (read) => {
      if (!first || !isLeft) return null;
      const found = await read<Reply<"PlannedMeals">>(
        "/planned-meals?" +
          new URLSearchParams({ start_on: first, end_on: day }),
      );
      return found && { from: first, plans: found.planned_meals };
    },
    { key: isLeft ? first : "" },
  );
  // What was read for another day, or before Leftovers was chosen, says nothing about this one.
  const isOld = isLeft && !!first && cooked.data?.from !== first;
  const { list, listProblem, retryList, recipe } = dishes;
  const all = useMemo(() => {
    const recipes = [...(list ?? [])]
      .sort(byTitle)
      .map(({ id, title, servings, total_minutes, drawing }): Found => ({
        key: id,
        pick: { recipe_id: id, meal_id: null, title, servings },
        line: minutesText(total_minutes),
        drawing: <DishDrawing words={drawing} className="w-12" />,
      }));
    const saved = (meals.data?.meals ?? []).map(
      ({ id, name, dish_count }): Found => ({
        key: id,
        pick: { recipe_id: null, meal_id: id, title: name, servings: null },
        line: `Saved meal, ${dish_count} ${dish_count === 1 ? "dish" : "dishes"}`,
      }),
    );
    return kind === "recipe"
      ? recipes
      : kind === "meal"
        ? saved
        : [...saved, ...recipes];
  }, [list, meals.data, kind]);
  const sources =
    !isLeft || cooked.data?.from !== first
      ? []
      : cooked.data.plans
          .filter((plan) => plan.kind === "cook")
          .reverse()
          .map((plan): Found => ({
            key: "plan:" + plan.id,
            pick: {
              ...{ recipe_id: plan.recipe_id, meal_id: plan.meal_id },
              ...{ title: plan.title, servings: null, from: plan.id },
            },
            line: "Planned " + whenText(plan, today),
            drawing: plan.recipe_id && (
              <DishDrawing
                words={recipe(plan.recipe_id)?.drawing}
                className="w-12"
              />
            ),
          }));
  const found = [...sources, ...all].filter(({ pick }) => matches(pick.title));
  const failed =
    (kind !== "meal" && !list && listProblem) ||
    (kind !== "recipe" && meals.state === "failed" && meals.error);
  const loading =
    !failed &&
    ((kind !== "meal" && !list) ||
      (kind !== "recipe" && meals.state === "loading") ||
      (isOld && !cooked.error));
  return (
    <div className="grid gap-3">
      <Chips label="What to plan" className="flex-wrap">
        {KINDS.filter(([id]) => mode === "add" || id !== "leftovers").map(
          ([id, name]) => (
            <Chip key={id} chosen={kind === id} onClick={() => onKind(id)}>
              {name}
            </Chip>
          ),
        )}
      </Chips>
      <Input
        label={isLeft ? "What is left over?" : "Find a dish"}
        type="search"
        autoComplete="off"
        maxLength={300}
        value={typed}
        error={error}
        onChange={(e) => setTyped(e.target.value)}
        // It would save the sheet, and nothing is picked yet.
        onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
      />
      {failed ? (
        <Failed
          title="The dishes could not load."
          onRetry={() => {
            void retryList();
            void meals.again();
          }}
        >
          <p>{failed}</p>
        </Failed>
      ) : loading ? (
        <Loading words="Loading your dishes…" />
      ) : (
        <>
          {isOld && cooked.error && (
            <div className="flex flex-wrap items-center gap-x-3">
              <Problem>
                What was planned before could not load. {cooked.error}
              </Problem>
              <Button look="link" onClick={() => void cooked.again()}>
                Try again
              </Button>
            </div>
          )}
          <ul aria-label="Dishes" className="grid">
            {found.slice(0, FIRST).map(({ key, pick, line, drawing }) => (
              <li key={key} className="border-b border-line">
                <button
                  type="button"
                  onClick={() => onPick(pick)}
                  className="presses flex min-h-14 w-full items-center gap-3 py-1 text-left hover:bg-hover motion-safe:transition"
                >
                  <span className="w-12 flex-none">{drawing}</span>
                  <span className="grid">
                    <span className="font-semibold wrap-anywhere">
                      {pick.title}
                    </span>
                    {line && <span className="text-sm text-quiet">{line}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p role="status" className="text-sm text-quiet empty:hidden">
            {!found.length
              ? all.length + sources.length
                ? "Nothing has a name like that."
                : kind === "meal"
                  ? "No saved meals yet."
                  : "No recipes yet."
              : found.length > FIRST &&
                `${found.length - FIRST} more. Type a part of the name to find them.`}
          </p>
        </>
      )}
    </div>
  );
}
