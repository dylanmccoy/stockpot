import { useRef, useState } from "react";
import type { Recipe } from "../../api";
import { sameValue } from "../../draftMerge";
import { useMode } from "../../mode";
import { Button } from "../../parts/Button";
import { Card } from "../../parts/Card";
import { Checkbox } from "../../parts/Checkbox";
import { Close, Dialog } from "../../parts/Dialog";
import { Input } from "../../parts/Field";
import { More } from "../../parts/More";
import { Problem } from "../../parts/Section";
import { Failed, Loading } from "../../parts/States";
import type { PlanSelection } from "../../PlanBatches";
import { AddToList, scaleOf } from "../../shopping/AddToList";
import { isFinal, usePanelRequest } from "../../usePanelRequest";
import { COOK_KEEPS } from "../PageBand";
import { choicesOf } from "../planView";
import { sameScale, servingsText } from "../servings";
import { answerWords, leftOut, mayHave, uncounted } from "../shoppingWords";
import type { AmountsOnPage } from "../useAmounts";
import type { Plan, Work } from "./choices";
import { badFactor, halfTyped } from "./factors";
import { LinkedRows } from "./LinkedRows";
import { NeedSettings } from "./NeedSettings";
import { PlanDetails, StockDetails } from "./PlanDetails";
import { plannedAmount, Row, StatusWord } from "./Row";
import { Lost, OldChoices, OtherChoices } from "./Settle";
import type { Choices } from "./useChoices";
import { useWorkedOut } from "./useWorkedOut";

const SAVED = "Saved as your cooking plan for this recipe";
const OFFLINE =
  "There is no connection, so nothing was saved. Your choices stay here.";
const NO_ANSWER =
  "No answer came, so your choices may not be saved. Press Save again to make sure. It saves them only once.";

const NOT_CHECKED =
  "Your choices are saved. What you have for them could not be checked.";

/** The answer first: whether everything is there with these choices. */
function Answer({
  plan,
  summary,
  waiting,
}: {
  plan: Plan;
  summary: NonNullable<Plan["summary"]>;
  waiting: boolean;
}) {
  const [first, ...more] = answerWords(summary);
  const maybe = [
    ...new Set(
      (plan.uses ?? []).flatMap((use) => uncounted(use as never) ?? []),
    ),
  ];
  return (
    <Card
      tone={summary.status === "ready" ? "good" : "notice"}
      role="status"
      aria-label="With these choices"
      aria-busy={waiting}
      className="grid gap-1 px-4 py-3"
    >
      <p className="font-bold">{first}</p>
      {more.map((line) => (
        <p key={line} className="text-sm">
          {line}
        </p>
      ))}
      {maybe.length > 0 && <p className="text-sm">{mayHave(maybe)}</p>}
    </Card>
  );
}

/** An exact number for the servings. The page follows it once it is a number that can be used. */
function Multiplier({
  recipe,
  amounts: { asked, change },
}: {
  recipe: Recipe;
  amounts: AmountsOnPage;
}) {
  const [typed, setTyped] = useState<{ text: string; at: string } | null>(null);
  const [wrong, setWrong] = useState("");
  // The buttons of the page change it too, and then what was typed here is old.
  const text = typed && typed.at === asked ? typed.text : asked;
  return (
    <form
      className="flex flex-wrap items-start gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const bad = badFactor(text);
        setWrong(bad);
        if (!bad && !sameScale(text.trim(), asked)) change(text.trim());
      }}
    >
      <Input
        label="Exact multiplier"
        hint={`${servingsText(asked, recipe.document.servings ?? null)} now. 1 is the recipe as written.`}
        inputMode="decimal"
        maxLength={20}
        value={text}
        error={wrong}
        onChange={(e) => {
          setTyped({ text: e.target.value, at: asked });
          setWrong("");
        }}
      />
      <Button type="submit" size="field" className="mt-7">
        Use this multiplier
      </Button>
    </form>
  );
}

/** Ticks of the ingredients and steps, which are saved with the choices. */
function Checklist({
  plan,
  recipe,
  work,
  onChange,
}: {
  plan: Plan;
  recipe: Recipe;
  work: Work;
  onChange: (checked: string[]) => void;
}) {
  return (
    <More title="Checklist">
      <p className="text-quiet">
        Tick what is ready. The ticks are saved with your choices.
      </p>
      {(["ingredients", "steps"] as const).map((field) => (
        <fieldset key={field}>
          <legend className="font-semibold">
            {field === "ingredients" ? "Ingredients" : "Steps"}
          </legend>
          {(plan.checklist?.[field] ?? recipe.document[field]).map((line) => {
            if (!line.id) return null;
            const id =
              (field === "ingredients" ? "ingredient:" : "step:") + line.id;
            return (
              <Checkbox
                key={id}
                checked={work.checked.includes(id)}
                onChange={(e) =>
                  onChange(
                    // In the server's order, so undoing a tick undoes the edit.
                    [
                      ...work.checked.filter((each) => each !== id),
                      ...(e.target.checked ? [id] : []),
                    ].sort(),
                  )
                }
              >
                {line.text}
              </Checkbox>
            );
          })}
        </fieldset>
      ))}
    </More>
  );
}

/**
 * What a cook uses of a recipe: the food and amount of each ingredient, and where its linked recipes
 * come from. It starts with the answer. The settings of a row show after a press on it. Every change
 * is worked out at once, and only Save keeps it for Cook.
 */
export function ChangeWhatIUse({
  recipe,
  choices,
  amounts,
  cooking,
  open: shows,
}: {
  recipe: Recipe;
  choices: Choices;
  amounts: AmountsOnPage;
  /** The household cooks it now. That cook keeps what it started with. */
  cooking: boolean;
  open: boolean;
}) {
  const { dev } = useMode();
  const { run, busy, error, setError } = usePanelRequest();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [asking, setAsking] = useState(false);
  const [row, setRow] = useState<string | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const { work, latest, saved, old } = choices;
  const scale = amounts.asked;
  const archived = !!recipe.archived;
  const held = !!work && halfTyped(work);
  const out = useWorkedOut({
    ...{ recipeId: recipe.id, choices, scale, held },
    open: shows && !archived,
  });
  const { plan } = out;

  if (choices.failed)
    return (
      <Failed
        title="Your choices could not load"
        onRetry={() => void run(async () => void (await choices.load()))}
      >
        <p>Cook works, and uses what you saved.</p>
      </Failed>
    );
  if (!plan || !work || !saved)
    return <Loading words="Loading your choices…" />;

  /** Nothing can be changed: it is archived, for an earlier recipe, or changed elsewhere. */
  const fixed = archived || old || !!latest;
  const toggle = (name: string) =>
    setRow((now) => (now === name ? null : name));
  const change = (patch: Partial<Work>) => {
    setMessage("");
    setError("");
    choices.change(patch);
  };
  const act = (action: () => Promise<unknown>) => {
    setMessage("");
    void run(async () => {
      await action();
    });
  };
  const save = () => {
    if (!navigator.onLine) {
      setMessage("");
      return setError(OFFLINE);
    }
    setSaving(true);
    act(async () => {
      try {
        if (await choices.save(scale)) setMessage(SAVED);
      } catch (e) {
        // The page says that nobody knows, for as long as that is so.
        if (isFinal(e)) throw e;
      } finally {
        setSaving(false);
      }
    });
  };
  const doing = {
    busy,
    run: (action: () => Promise<void>) => act(action),
  };
  const lineOf = (id: string) =>
    plan.summary?.lines.find(
      (line) => !line.batch_id && line.requirement_id === id,
    );
  /** Lines that nobody could read. They have nothing to choose. */
  const unread = plan.unresolved.filter(
    (line) =>
      !plan.requirements.some(
        ({ ingredient_id }) =>
          ingredient_id ===
          (line as { ingredient_id?: string | null }).ingredient_id,
      ),
  );
  const why = latest
    ? "First choose which of the two to keep, above."
    : held
      ? "A number is not complete yet."
      : "";
  const servings = servingsText(scale, recipe.document.servings ?? null);
  return (
    <div className="grid gap-5 md:w-3/4">
      {cooking && (
        <Card tone="notice" className="px-4 py-3">
          {COOK_KEEPS}. What you change here is for the next cook.
        </Card>
      )}
      {archived && (
        <Card tone="notice" className="px-4 py-3">
          This recipe is archived. Unarchive the recipe first to change what you
          use.
        </Card>
      )}
      <OtherChoices
        choices={choices}
        busy={busy}
        onSettled={(both) => {
          setError("");
          if (both) save();
        }}
      />
      {old && !latest && (
        <OldChoices recipe={recipe} choices={choices} doing={doing} />
      )}
      <Lost lost={choices.lost} />
      {!old && !latest && (
        <>
          {plan.summary ? (
            <Answer plan={plan} summary={plan.summary} waiting={out.waiting} />
          ) : (
            <div className="grid justify-items-start gap-2">
              <Problem>{NOT_CHECKED}</Problem>
              <Button
                disabled={busy}
                onClick={() => act(async () => void (await choices.load()))}
              >
                Try again
              </Button>
            </div>
          )}
          {out.error && (
            <div className="grid justify-items-start gap-2">
              <Problem>
                This could not be worked out, so the amounts below are from
                before. {out.error}
              </Problem>
              <Button onClick={out.retry}>Try again</Button>
            </div>
          )}
        </>
      )}
      <section aria-label="Ingredients to use" className="grid gap-1">
        <h3 className="text-lg font-bold">
          Ingredients for{" "}
          {old || latest || archived
            ? servingsText(plan.scale, recipe.document.servings ?? null)
            : servings}
        </h3>
        <ul>
          {plan.requirements.map((need) => {
            const line = lineOf(need.id);
            const selection = work.selections[need.id];
            const name = "need:" + need.id;
            const update = (patch: Partial<PlanSelection>) =>
              change({
                selections: {
                  ...work.selections,
                  [need.id]: { ...selection, ...patch },
                },
              });
            return (
              <Row
                key={need.id}
                food={line?.food ?? need.food}
                amount={plannedAmount(need.original, need, line?.display)}
                status={
                  need.included
                    ? old
                      ? undefined
                      : (line?.status ?? "unsure")
                    : "left_out"
                }
                open={!fixed && row === name}
                onOpen={fixed || !selection ? undefined : () => toggle(name)}
              >
                {selection && (
                  <NeedSettings
                    need={need}
                    selection={selection}
                    stock={plan.stock_check?.rows.find(
                      (each) => each.requirement_id === need.id,
                    )}
                    line={line}
                    onChange={update}
                    askPicked={() =>
                      out.picked(
                        {
                          ...work,
                          selections: {
                            ...work.selections,
                            [need.id]: {
                              ...selection,
                              ...{ explicit: false, stock_food_id: null },
                              ...{ substitute: null, substitution_factor: "1" },
                              choice_id: need.choices[0]?.id ?? "",
                            },
                          },
                        },
                        need.id,
                      )
                    }
                  />
                )}
                {dev && <StockDetails plan={plan} need={need} />}
              </Row>
            );
          })}
          {unread.map(({ text }, i) => (
            <li
              key={i}
              className="flex min-h-11 items-center gap-3 border-b border-line py-2 last:border-b-0"
            >
              <span className="grow">{text}</span>
              <StatusWord status="unsure" />
            </li>
          ))}
        </ul>
      </section>
      <LinkedRows
        plan={plan}
        choices={work.choices}
        open={fixed ? null : row}
        onOpen={fixed ? undefined : toggle}
        onChange={(next) => change({ choices: next })}
      />
      {!archived && !old && (
        <div className="grid justify-items-start gap-2">
          <Button
            ref={saveButton}
            look="main"
            disabled={!!why}
            busy={saving && "Saving…"}
            aria-describedby="change-what-i-use-save"
            onClick={save}
          >
            Save
          </Button>
          <div id="change-what-i-use-save" className="grid gap-1">
            {/* The other choices say it themselves. */}
            {error && !latest && <Problem>{error}</Problem>}
            <p role="status" className="empty:hidden">
              {why ||
                message ||
                (choices.unanswered && !saving
                  ? NO_ANSWER
                  : choices.changed
                    ? "Not saved yet, so Cook does not use your changes."
                    : !saved.version
                      ? "Nothing is saved, so Cook follows the recipe."
                      : "")}
            </p>
            {!choices.stored && (
              <p>This browser cannot keep your changes for a reload.</p>
            )}
          </div>
        </div>
      )}
      {(archived || old) && error && <Problem>{error}</Problem>}
      {!archived && (
        <More title="More">
          {!old && !latest && (
            <>
              <Multiplier recipe={recipe} amounts={amounts} />
              <AddToList
                about={"plan:" + recipe.id}
                blocked={
                  held
                    ? "A number is not complete yet."
                    : out.waiting
                      ? "Working out what you need…"
                      : out.error
                        ? "Your last change is not worked out yet. Press Try again above."
                        : plan.summary
                          ? ""
                          : "What you have is not checked yet. Press Try again above."
                }
                dishes={() => [
                  {
                    title: recipe.document.title,
                    left: plan.summary ? leftOut(plan.summary) : [],
                    sent: {
                      ...{ recipe_id: recipe.id, scale: scaleOf(scale) },
                      ...choicesOf(plan),
                    } as never,
                  },
                ]}
              />
              <Checklist
                plan={plan}
                recipe={recipe}
                work={work}
                onChange={(checked) => change({ checked })}
              />
            </>
          )}
          {(!!saved.version ||
            choices.changed ||
            !sameValue(work.checked, saved.checked)) && (
            <Button
              look="danger"
              className="justify-self-start"
              onClick={() => setAsking(true)}
            >
              Go back to the recipe
            </Button>
          )}
        </More>
      )}
      {dev && !old && <PlanDetails plan={plan} recipe={recipe} />}
      <Dialog
        title="Go back to the recipe?"
        description="Your choices for it are removed, saved or not. Cook then follows the recipe as it is written."
        open={asking}
        onOpenChange={setAsking}
        returnTo={() => saveButton.current}
        actions={
          <>
            <Close>
              <Button>Keep my choices</Button>
            </Close>
            <Button
              look="danger"
              onClick={() => {
                setAsking(false);
                act(async () => {
                  await choices.clear();
                  setMessage("Cook follows the recipe as it is written.");
                });
              }}
            >
              Remove my choices
            </Button>
          </>
        }
      />
    </div>
  );
}
