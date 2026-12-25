import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { finishOf, type ReadCook } from "../cooking/cooks";
import { buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { about, inWords } from "./answers";
import { RecordOf, UndoCook } from "./RecordView";
import type { useFinish } from "./useFinish";
import { listOf } from "./words";

type Finish = ReturnType<typeof useFinish>;

const List = ({ of }: { of: string[] }) => (
  <ul className="list-disc pl-5">
    {of.map((words) => (
      <li key={words} className="wrap-anywhere">
        {words}
      </li>
    ))}
  </ul>
);

/** Answers that were not saved, because something else was. */
export function Unsaved({ finish }: { finish: Finish }) {
  const { told, answers, recorded, open, nameOf, today } = finish;
  if (told)
    return (
      <Card role="alert" tone="notice" className="grid gap-2 p-4">
        <p className="font-bold">
          Your first Done had arrived. {told.saved}. Your later answers are not
          saved.
        </p>
        <p>Not saved:</p>
        <List of={told.not} />
        {!told.whole && <p>What it saved is on the page of this cook.</p>}
      </Card>
    );
  // With a dish still open, only what is about the others is lost.
  const all = !open.length || finish.cook.data?.state !== "active";
  const lost = inWords(
    {
      ...about(
        answers,
        (scope) => all || recorded.includes(scope),
        () => all,
      ),
      ...(!all && { deduct: true }),
    },
    nameOf,
    today,
  );
  if (!lost.length) return null;
  return (
    <Card role="status" tone="notice" className="grid gap-2 p-4">
      <p className="font-bold">
        {all
          ? finish.cook.data?.undone
            ? "You had answered here:"
            : "Your answers are not saved:"
          : `${listOf(recorded.map(nameOf))} ${recorded.length > 1 ? "were" : "was"} finished without these answers:`}
      </p>
      <List of={lost} />
    </Card>
  );
}

/** The page of a cook that goes on no more: what was recorded, and which answers were not. */
export function Ended({ finish, cook }: { finish: Finish; cook: ReadCook }) {
  const { undone, cook_records: records, state } = cook;
  const shown = (words: ReactNode) => (
    <p className="text-xl leading-snug font-bold">{words}</p>
  );
  return (
    <>
      {undone ? (
        <>
          {shown(`${undone.undone_by} took this cook back`)}
          {undone.cook_session_id && (
            <Link
              to={finishOf({ id: undone.cook_session_id })}
              className={buttonLook({
                look: "main",
                className: "justify-self-start",
              })}
            >
              Go on with it
            </Link>
          )}
        </>
      ) : state === "abandoned" ? (
        <>
          {shown("This cook was dropped")}
          <p>
            {records.length
              ? "What was finished before that stays saved. The rest was not."
              : "Nothing of it was saved, and stock did not change."}
          </p>
        </>
      ) : null}
      <Unsaved finish={finish} />
      {!undone &&
        records.map(({ id }) => (
          <RecordOf key={id} id={id} names={finish.names} said />
        ))}
      {!undone && state === "completed" && records.length === 1 && (
        <UndoCook
          id={records[0].id}
          name={listOf(cook.parts.map(({ title }) => title))}
        />
      )}
      <Link
        to="/meals"
        className={buttonLook({ className: "justify-self-start" })}
      >
        Go to Meals
      </Link>
    </>
  );
}
