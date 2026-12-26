import { useId, useState } from "react";
import { Chip } from "../parts/Chip";
import { More } from "../parts/More";
import { Leaves } from "../recipe/line/Leaves";
import { stockOf, type Answers, type Review } from "./answers";
import type { Amounts } from "./useFinish";
import { listOf } from "./words";

const ASKS = "Did anything run out?";
type Gone = Answers["gone"];
type Props = {
  review: Review | null;
  answers: Answers;
  /** Something leaves stock by itself. */
  lowers: boolean;
  /** The foods that something is kept of, so that they cannot be gone. */
  kept: ReadonlyMap<string, string>;
  /** The foods have just come to stand elsewhere, so a press now was aimed at something else. */
  moved: boolean;
  onGone: (change: (gone: Gone) => Gone) => void;
  /** A food that had the focus is no longer there. */
  onLost: () => void;
};

/** The foods of the cook, to tap those that ran out. Without any it is not there. */
export function RanOut(props: Props) {
  const title = useId();
  if (!props.review?.foods.length) return null;
  return (
    <section aria-labelledby={title} className="grid gap-2">
      <h2 id={title} className="text-xl leading-snug font-bold">
        {ASKS}
      </h2>
      <Foods {...props} review={props.review} titleId={title} />
    </section>
  );
}

const WORDS = {
  loading: "Still being worked out",
  failed: "Could not load",
  none: "Choose a dish first",
  nothing: "Nothing to choose",
  ready: "Tap to choose",
};
/**
 * The same behind a row, for a page that was shown before anyone knew the foods. The row is as high
 * as the longest of its words, so what comes in late moves nothing.
 */
export function RanOutRow({
  state,
  ...props
}: Props & { state: Amounts["state"] }) {
  const title = useId();
  const [open, setOpen] = useState(false);
  const { review, answers } = props;
  const foods = review?.foods ?? [];
  if (open && !foods.length) setOpen(false);
  const chosen = foods.filter(({ id }) => id in answers.gone).length;
  const words = foods.length
    ? chosen
      ? `${chosen} chosen`
      : WORDS.ready
    : WORDS[state === "ready" ? "nothing" : state];
  return (
    <More
      open={open}
      off={!foods.length}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      title={
        <>
          <span
            id={title}
            role="heading"
            aria-level={2}
            className="block text-xl leading-snug font-bold"
          >
            {ASKS}
          </span>
          <span className="grid text-sm font-normal">
            <span className="col-start-1 row-start-1">{words}</span>
            {Object.values(WORDS).map((each) => (
              <span
                key={each}
                aria-hidden="true"
                className="invisible col-start-1 row-start-1"
              >
                {each}
              </span>
            ))}
          </span>
        </>
      }
    >
      {review && !!foods.length && (
        <Foods {...props} review={review} titleId={title} />
      )}
    </More>
  );
}

function Foods({
  review: { foods },
  answers,
  lowers,
  kept,
  moved,
  onGone,
  onLost,
  titleId,
}: Props & { review: Review; titleId: string }) {
  const why = useId();
  return (
    <div className="grid gap-2">
      <p className="text-quiet">
        {lowers && "Stock goes down by what the recipe used. "}
        Tap only what is gone, and it goes on the shopping list.
      </p>
      <div
        role="group"
        aria-labelledby={titleId}
        className="flex flex-wrap gap-2 pt-1"
      >
        {foods.map((food) => (
          <Leaves key={food.id} onGone={onLost}>
            <Chip
              chosen={food.id in answers.gone}
              disabled={kept.has(food.id)}
              aria-describedby={kept.has(food.id) ? why : undefined}
              onClick={() => {
                if (moved) return;
                onGone(({ [food.id]: was, ...others }) =>
                  was
                    ? others
                    : {
                        ...others,
                        [food.id]: { name: food.name, stock: stockOf(food) },
                      },
                );
              }}
            >
              {food.name}
            </Chip>
          </Leaves>
        ))}
      </div>
      {foods.some((food) => kept.has(food.id)) && (
        <p id={why} className="text-sm text-quiet">
          {listOf(
            foods.filter(({ id }) => kept.has(id)).map(({ name }) => name),
          )}{" "}
          cannot be gone, because you add what you kept to it.
        </p>
      )}
    </div>
  );
}
