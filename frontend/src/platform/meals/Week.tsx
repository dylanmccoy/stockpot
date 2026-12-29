import { useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Reply } from "../api";
import { useOnline } from "../pages/useOnline";
import { Button, buttonLook } from "../parts/Button";
import { Dialog, Close } from "../parts/Dialog";
import { Failed, Loading } from "../parts/States";
import { useFocusLost } from "../useFocusLost";
import { errorText, usePanelRequest } from "../usePanelRequest";
import { onto } from "./amounts";
import {
  addDays,
  dateText,
  dayName,
  daysOn,
  isWeek,
  nearDay,
  onDay,
  WEEK,
} from "./days";
import {
  cookingFor,
  newChoice,
  newJob,
  OFFLINE,
  placeOf,
  removing,
  waitingText,
  type Job,
  type Row,
} from "./jobs";
import { usePlans } from "./Plans";
import { PlanRow } from "./PlanRow";
import { isLast, titled, type Lacks, type Plan } from "./planWords";
import { ideasFor } from "./useIdeas";
import type { Dishes } from "./useWeek";
import { WHOLE_WEEK, type WeekShopping } from "./weekShopping";
import { focusInView } from "../steadyPage";

const MEALS = "/meals";
const link = (from: string, today: string) =>
  from === today ? MEALS : MEALS + "?from=" + from;

/** The seven days from one on: what is planned, what it lacks and what is still open. */
export function Week({
  from,
  today,
  plans,
  rows,
  problem,
  onRetry,
  lacks,
  dishes,
  shopping,
  out,
  canShop,
}: {
  from: string;
  today: string;
  /** Null until these days were read. */
  plans: Plan[] | null;
  /** The same as they show, with what an Undo brings back. */
  rows: Row[] | null;
  problem: string;
  onRetry: () => void;
  lacks: Map<string, Lacks>;
  dishes: Dishes;
  shopping: WeekShopping;
  /** The plans that nobody could work out, so that the list lacks their food. */
  out: Plan[];
  /** Whether the week has a plan that the list can take. `soon` once an Undo is saved. */
  canShop: boolean | "soon";
}) {
  const offline = !useOnline();
  const why = useId();
  const soon = useId();
  const [asking, setAsking] = useState<Plan | null>(null);
  const [last, setLast] = useState<Plan | null>(null);
  const { ask } = usePlans();
  const isNow = from === today;
  const end = addDays(from, WEEK - 1);
  const remove = (plan: Plan, final: boolean) =>
    ask(
      newJob({
        ...{ act: "remove", day: plan.planned_on, final },
        said: `Removed ${titled(plan)} from ${dayName(plan.planned_on, today)}`,
        steps: [removing(plan, placeOf(plans ?? [], plan))],
      }),
    );
  const week = shopping.stateOf(WHOLE_WEEK);
  const weekLink = (to: string, words: string) =>
    isWeek(to) && (
      <Link to={link(to, today)} className={buttonLook({ look: "link" })}>
        {words}
      </Link>
    );
  return (
    <section aria-labelledby="week" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <h2 id="week" className="text-xl font-bold">
          {isNow ? "This week" : `${dateText(from)} to ${dateText(end)}`}
        </h2>
        <nav aria-label="Weeks" className="-mx-2 flex flex-wrap gap-x-2">
          {weekLink(addDays(from, -WEEK), "Previous week")}
          {!isNow && weekLink(today, "This week")}
          {weekLink(addDays(from, WEEK), "Next week")}
        </nav>
      </div>
      {offline && (
        <p id={why} className="text-sm text-quiet">
          {OFFLINE}
        </p>
      )}
      {problem && plans && (
        <p role="status" className="text-sm text-quiet">
          This may not be the latest plan. It is read again by itself.
        </p>
      )}
      {dishes.problem && (
        <div className="flex flex-wrap items-center gap-x-3 text-sm text-quiet">
          <p role="status">
            Some dishes could not load, so not everything about them shows.
          </p>
          <Button
            look="link"
            disabled={offline}
            focusableWhenDisabled
            aria-describedby={offline ? why : undefined}
            onClick={dishes.retry}
          >
            Try again
          </Button>
        </div>
      )}
      {!plans && problem ? (
        <Failed title="These days could not load." onRetry={onRetry}>
          <p>{problem}</p>
        </Failed>
      ) : !plans || !rows ? (
        <Loading words="Loading these days…" />
      ) : (
        <ul aria-labelledby="week" className="@container">
          {daysOn(from).map((day) => (
            <Day
              key={day}
              {...{ day, today, lacks, dishes, shopping }}
              all={plans}
              rows={rows}
              why={offline ? why : undefined}
              onRemove={(plan) => {
                if (plan.status === "planned" && !isLast(plan))
                  return remove(plan, false);
                setLast(plan);
                setAsking(plan);
              }}
            />
          ))}
        </ul>
      )}
      {isNow && canShop && (
        <div className="grid justify-items-start gap-2 py-2">
          <Button
            busy={week.busy && "Adding…"}
            disabled={offline || canShop === "soon"}
            focusableWhenDisabled
            aria-describedby={
              offline ? why : canShop === "soon" ? soon : undefined
            }
            onClick={() => void shopping.add()}
          >
            Add what these days need to the shopping list
          </Button>
          {canShop === "soon" && (
            <span id={soon} className="sr-only">
              This waits until the week is saved.
            </span>
          )}
          {week.words && <p role="status">{week.words}</p>}
          {week.problem && (
            <p role="alert" className="font-semibold text-bad">
              {week.problem}
            </p>
          )}
          {!!out.length && (
            <p className="text-sm text-quiet">
              Left out, because nobody can work{" "}
              {out.length === 1 ? "it" : "them"} out now:{" "}
              {out.map(titled).join(", ")}
            </p>
          )}
        </div>
      )}
      <Dialog
        title={`Remove ${last?.title}?`}
        description={
          last &&
          `It is taken off ${dayName(last.planned_on, today)}. ${
            last.status === "planned"
              ? "Its recipe is archived, so it cannot be planned again until that is unarchived."
              : "What was cooked stays, with all that was recorded of it."
          } This cannot be undone.`
        }
        open={!!asking}
        onOpenChange={(open) => !open && setAsking(null)}
        returnTo={() => last && menuOf(last)}
        actions={
          <>
            <Close>
              <Button>Keep it</Button>
            </Close>
            <Button
              look="danger"
              onClick={() => {
                if (asking) remove(asking, true);
                setAsking(null);
              }}
            >
              Remove
            </Button>
          </>
        }
      />
    </section>
  );
}

export const menuOf = ({ id }: Pick<Plan, "id">) =>
  document.querySelector<HTMLElement>(
    `#${CSS.escape("plan-" + id)} [data-menu]`,
  );

function Day({
  day,
  today,
  all,
  rows,
  lacks,
  dishes,
  shopping,
  why,
  onRemove,
}: {
  day: string;
  today: string;
  /** Every plan of the week, in the order of the server. */
  all: Plan[];
  /** The same as they show. */
  rows: Row[];
  lacks: Map<string, Lacks>;
  dishes: Dishes;
  shopping: WeekShopping;
  /** What says why nothing can be saved now. */
  why: string | undefined;
  onRemove: (plan: Plan) => void;
}) {
  const { read } = usePanelRequest();
  const { jobs, latest, chosenSince, ask, setChoice } = usePlans();
  const [picking, setPicking] = useState(false);
  const running = useRef(false);
  const [note, setNote] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const plans = all.filter(({ planned_on }) => planned_on === day);
  const shown = rows.filter(({ plan }) => plan.planned_on === day);
  // An Undo on its way shows in the row of its plan.
  const own = jobs.filter(
    ({ act, day: of, state, late }) =>
      of === day && (act !== "undo" || state !== "sending" || late),
  );
  const isOpen = day >= today;
  const isPick = ({ act, day: of, state }: Job) =>
    act === "pick" && of === day && state !== "refused";
  const pickJob = jobs.find(isPick);
  const dinner = shown.some(({ plan }) => plan.slot === "dinner");
  const name = dayName(day, today);
  const toHeading = () => focusInView(heading.current);
  const off = {
    ...{ disabled: !!why, focusableWhenDisabled: true },
    "aria-describedby": why,
  };

  /** Plans the best idea for this day that is not on its way to another one. */
  async function pick() {
    if (running.current || latest().some(isPick)) return;
    running.current = true;
    setPicking(true);
    setNote("");
    const asked = Date.now();
    try {
      const found = await read<Reply<"DinnerIdeas">>(ideasFor(day));
      if (!found) return;
      const others = chosenSince(asked);
      const idea = found.ideas.find(({ recipe }) => !others.has(recipe.id));
      if (!idea)
        return setNote(
          `No idea is left ${day === today ? "for today" : "for " + name}.`,
        );
      ask(
        newJob({
          ...{ act: "pick", day },
          said: `Planned ${idea.recipe.title} ${onDay(day, today)}`,
          steps: [cookingFor(day, idea.recipe)],
        }),
      );
    } catch (e) {
      setNote("Nothing was picked. " + errorText(e));
    } finally {
      running.current = false;
      setPicking(false);
    }
  }

  return (
    // With large text on a phone, the day stands above its plans.
    <li
      data-day
      className="grid gap-x-2 border-b border-line py-3 @list-row:grid-cols-[4.25rem_1fr] md:grid-cols-[6rem_1fr] md:gap-x-4"
    >
      <div className="flex flex-col items-start self-start">
        <h3
          ref={heading}
          id={"day-" + day}
          tabIndex={-1}
          aria-label={day === today ? "Today" : name}
          className="pt-2 font-bold"
        >
          {day === today ? "Today" : nearDay(day, today)}
        </h3>
        {isOpen && (
          <Button
            look="link"
            data-add
            aria-label={`Add to ${name}`}
            {...off}
            onClick={() => setChoice(newChoice(day))}
            className="-ml-2"
          >
            Add
          </Button>
        )}
      </div>
      <div className="grid content-center gap-2">
        {!!shown.length && (
          <ul
            aria-label={"Planned " + onDay(day, today)}
            className="grid gap-3"
          >
            {shown.map(({ key, plan, undo }) => (
              <PlanRow
                key={key}
                {...{ plan, undo, today, dishes, shopping, off }}
                beside={plans.filter(({ slot }) => slot === plan.slot)}
                lacks={lacks.get(plan.id)}
                onRemove={() => onRemove(plan)}
                onGone={toHeading}
              />
            ))}
          </ul>
        )}
        {own.map((job) => (
          <JobLine key={job.id} {...{ job, off }} onGone={toHeading} />
        ))}
        {isOpen && !dinner && !pickJob && (
          <PickForMe
            {...{ off, name, onGone: toHeading }}
            busy={picking}
            onPick={() => void pick()}
          />
        )}
        {note && !dinner && <p role="status">{note}</p>}
      </div>
    </li>
  );
}

function PickForMe({
  off,
  name,
  busy,
  onPick,
  onGone,
}: {
  off: object;
  name: string;
  busy: boolean;
  onPick: () => void;
  onGone: () => void;
}) {
  const box = useFocusLost<HTMLDivElement>(onGone);
  return (
    <div ref={box} data-pick className="grid">
      <Button
        {...off}
        aria-label={"Pick for me, " + name}
        busy={busy && "Picking…"}
        onClick={onPick}
        look="empty"
      >
        Pick for me
      </Button>
    </div>
  );
}

/** What has no answer yet on this day, or why it was refused. */
function JobLine({
  job,
  off,
  onGone,
}: {
  job: Job;
  off: object;
  onGone: () => void;
}) {
  const { resend, forget, setChoice } = usePlans();
  const box = useFocusLost<HTMLDivElement>(onGone);
  const { id, state, problem, choice } = job;
  return (
    <div
      ref={box}
      className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1"
    >
      {state === "refused" ? (
        <>
          <p role="alert" className="font-semibold text-bad">
            {problem?.words}
          </p>
          {choice && (
            <Button
              onClick={() => {
                forget(id);
                setChoice(onto(choice, problem!));
              }}
            >
              Open it again
            </Button>
          )}
          <Button look="link" onClick={() => forget(id)}>
            Close
          </Button>
        </>
      ) : (
        <>
          <p role="status">{waitingText(job)}</p>
          {(state === "unanswered" || job.late) && (
            // It stays while it is sent again, which each read can do.
            <Button
              {...off}
              busy={state === "sending" && "Trying again…"}
              onClick={() => resend(id)}
            >
              Try again
            </Button>
          )}
        </>
      )}
    </div>
  );
}
