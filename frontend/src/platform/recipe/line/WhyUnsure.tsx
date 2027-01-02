import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Line } from "../../api";
import { Button, buttonLook } from "../../parts/Button";
import { Problem } from "../../parts/Section";
import { Loading } from "../../parts/States";
import { HowMuch, useFocusKept } from "../../stock/OpenFood";
import type { Named } from "../../stock/useFoodStock";
import { useOnline } from "../../pages/useOnline";
import type { Reason } from "../marks";
import { reasonWords } from "./reasonWords";
import type { Settling } from "./useSettling";

/** What takes a cook from a reason to where it is settled. */
export type Way = { name: string; press: () => void };
export type Ways = Partial<
  Record<"foods" | "review" | "units" | "cook" | "servings", Way>
>;

/** What is said of the stock of a food settles these, here. */
const BY_STOCK: ReadonlyArray<Reason["cause"]> = [
  "never_checked",
  "needs_count",
  "untracked",
  "too_close",
  "cannot_tell",
];
const WAYS: Partial<Record<Reason["cause"], Array<keyof Ways>>> = {
  not_converted: ["units", "review"],
  other_kind: ["foods", "review"],
  unread_line: ["review"],
  remark: ["review"],
  no_food: ["foods"],
  typed: ["cook"],
  waits_for_amount: ["cook"],
  not_worked_out: ["servings"],
};
/** Whether a reason leads there, so that the sheet needs no other button for it. */
export const leadsTo = (reasons: Reason[], way: keyof Ways) =>
  reasons.some(({ cause }) => WAYS[cause]?.includes(way));

const isOf = (food: Named) => (reason: Reason) =>
  reason.food?.id === food.id && BY_STOCK.includes(reason.cause);

/**
 * Each reason why a line is “Not sure”, with what settles it. The stock of a food is settled right
 * here, and that control stays until the sheet closes, also once its reason is gone.
 */
export function WhyUnsure({
  reasons,
  line,
  unread,
  fixed,
  ways,
  settling,
  onFocusLost,
}: {
  reasons: Reason[];
  line: Line;
  /** What the sheet says of a line that was not read well. */
  unread?: string;
  /** Kitchen view and an archived recipe only say why. */
  fixed: boolean;
  ways: Ways;
  settling: Settling;
  /** What was pressed in here is gone, so the focus goes elsewhere. */
  onFocusLost: () => void;
}) {
  const { look } = settling;
  const { entries } = settling.corrections;
  /** The foods whose stock was in question since the sheet opened, or that a sheet left something unsaved of. */
  const [met, setMet] = useState<Named[]>([]);
  const ofLine = (line.interpretation?.requirements ?? []).flatMap(
    ({ choices }) => choices.flatMap(({ food_id }) => food_id ?? []),
  );
  const asked = [
    ...reasons.flatMap((reason) =>
      reason.food && isOf(reason.food)(reason) ? [reason.food] : [],
    ),
    ...ofLine.flatMap((id) =>
      entries[id] && settling.asked(id) ? [{ id, name: entries[id].name }] : [],
    ),
  ];
  const more = asked.filter(
    ({ id }, i) =>
      asked.findIndex((each) => each.id === id) === i &&
      !met.some((each) => each.id === id),
  );
  if (!fixed && more.length) setMet([...met, ...more]);
  useEffect(() => {
    if (met.length) look(met);
  }, [met, look]);

  const others = reasons.filter(
    (reason) => fixed || !met.some((food) => isOf(food)(reason)),
  );
  if (!met.length && !others.length) return null;
  /** One that several reasons lead to stands at the last of them. */
  const waysOf = (at: number) =>
    (WAYS[others[at].cause] ?? []).flatMap((way) =>
      others.slice(at + 1).some(({ cause }) => WAYS[cause]?.includes(way))
        ? []
        : (ways[way] ?? []),
    );
  return (
    <ul
      aria-label={reasons.length ? "Why it is not sure" : "How much there is"}
      className="grid gap-4"
    >
      {met.map((food) => (
        <li key={food.id} className="grid gap-3">
          {reasons.filter(isOf(food)).map((reason) => (
            <p key={reason.cause}>{reasonWords(reason, line)}</p>
          ))}
          {!reasons.some(isOf(food)) && (
            <p className="font-semibold">{food.name}</p>
          )}
          <Settle
            food={food}
            told={reasons.some(isOf(food))}
            settling={settling}
            onFocusLost={onFocusLost}
          />
        </li>
      ))}
      {others.map((reason, i) => (
        <li
          key={[reason.cause, reason.food?.id, reason.text].join(":")}
          className="grid justify-items-start gap-2"
        >
          <p>{reasonWords(reason, line, unread)}</p>
          {!fixed && reason.cause === "maybe_made" && reason.food && (
            <AboutFood food={reason.food} />
          )}
          {!fixed && waysOf(i).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {waysOf(i).map(({ name, press }) => (
                <Button key={name} onClick={press}>
                  {name}
                </Button>
              ))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export const AboutFood = ({ food }: { food: Named }) => (
  <Link
    to={"/foods/" + encodeURIComponent(food.id)}
    className={buttonLook({ look: "link" })}
  >
    More about {food.name}
  </Link>
);

/** Says how much there is of one food, as Stock does. */
function Settle({
  food,
  told,
  settling,
  onFocusLost,
}: {
  food: Named;
  /** A reason about its stock stands above it. */
  told: boolean;
  settling: Settling;
  onFocusLost: () => void;
}) {
  const online = useOnline();
  const { foods, problem, again, corrections, onTracked } = settling;
  const now = foods?.find(({ id }) => id === food.id);
  const waits = !!corrections.entries[food.id]?.change;
  const focus = useFocusKept(waits, onFocusLost);
  if (!now)
    return problem ? (
      <div className="grid justify-items-start gap-2">
        <Problem>{problem}</Problem>
        <Button onClick={() => void again()}>Try again</Button>
      </div>
    ) : (
      <Loading words="Looking up how much there is…" />
    );
  // Nothing that is said of its stock would change that.
  if (now.mode === "always") return null;
  return (
    <div {...focus} role="group" aria-label={now.name} className="grid gap-3">
      <HowMuch
        food={now}
        corrections={corrections}
        offline={!online}
        told={told}
        onLook={() => void again()}
        onTracked={onTracked}
      />
    </div>
  );
}
