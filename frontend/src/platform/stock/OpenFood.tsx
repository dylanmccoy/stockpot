import { useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import { stateWords } from "../foodState";
import { Link } from "react-router-dom";
import { Button } from "../parts/Button";
import { Tick } from "../parts/Checkbox";
import { AmountInput, Select } from "../parts/Field";
import { More } from "../parts/More";
import { Problem } from "../parts/Section";
import { LEVELS } from "../stockLevels";
import { ExactChange } from "./ExactChange";
import { chosenWords, isHeld, Moved, type Fix } from "./Fix";
import { FoodHistory } from "./FoodHistory";
import { StartTracking, Tracking, type Tracked } from "./Tracking";
import {
  newChange,
  seenAs,
  type Change,
  type LevelWord,
  type Typed,
} from "./useCorrections";
import { balanceAt, baseUnit, levelBalance, UNITS } from "./units";
import {
  balanceWords,
  isTracked,
  lookOf,
  MODES,
  NEEDS_COUNT,
  placeOf,
  SET_LEVELS,
  unitName,
  type Balance,
  type Place,
  type StockedFood,
} from "./words";

/**
 * Finds that what had the focus is gone or takes no press any more, once nothing is on its way.
 * Then the keyboard would start from the top of the page.
 */
export function useFocusKept(waits: boolean, onLost: () => void) {
  const last = useRef<HTMLElement | null>(null);
  const isLost = (at: HTMLElement) =>
    !at.isConnected || at.matches(":disabled");
  useLayoutEffect(() => {
    if (waits || !last.current || !isLost(last.current)) return;
    last.current = null;
    // A browser takes the focus off a button that takes no press only when it draws. By then the
    // cook can be in another field, which keeps it.
    requestAnimationFrame(() => {
      const now = document.activeElement as HTMLElement | null;
      if (!now || now === document.body || isLost(now)) onLost();
    });
  });
  return {
    onFocus: (e: FocusEvent) => {
      last.current = e.target as HTMLElement;
    },
    onBlur: (e: FocusEvent) => {
      if (!isLost(e.target as HTMLElement)) last.current = null;
    },
  };
}

type Control = Omit<Fix, "room"> & {
  /** There is no connection, so nothing can be sent. Stock leaves it out and keeps the press for later. */
  offline?: boolean;
  /** The page says above it why it needs a count. */
  told?: boolean;
};

/** What says how much there is of a food, or how to track it, and what became of the last press. */
export function HowMuch({
  onTracked,
  ...fix
}: Control & { onTracked: Tracked }) {
  const { food, corrections, offline } = fix;
  const problem = corrections.problems[food.id];
  return (
    <>
      <Unsettled {...fix} />
      {problem && <Problem>{problem}</Problem>}
      <OtherWay {...fix} />
      {food.mode === "presence" && <Levels {...fix} />}
      {food.mode === "quantity" && <Amounts {...fix} />}
      {!isTracked(food) && (
        <StartTracking
          food={food}
          waits={isHeld(fix)}
          offline={offline}
          onTracked={onTracked}
        />
      )}
    </>
  );
}

/** What corrects one food, below its row. */
export function OpenFood({
  onTracked,
  onFocusLost,
  ...fix
}: Fix & {
  onTracked: Tracked;
  /** What was pressed in here is gone, so the focus goes elsewhere. */
  onFocusLost: () => void;
}) {
  const { food, corrections } = fix;
  const entry = corrections.entries[food.id];
  const [shown, setShown] = useState({
    exact: !!entry?.exact,
    history: false,
    tracking: false,
  });
  const waits = isHeld(fix);
  const focus = useFocusKept(waits, onFocusLost);
  return (
    <div {...focus} className="grid w-full max-w-text gap-3">
      <HowMuch {...fix} onTracked={onTracked} />
      <div>
        {isTracked(food) && (
          <More
            title="Exact change"
            // It stays as it is once its entry is saved or given up.
            open={shown.exact || !!entry?.exact}
            onToggle={(e) => {
              const { open } = e.currentTarget;
              setShown((now) => ({ ...now, exact: open }));
            }}
          >
            <ExactChange {...fix} />
          </More>
        )}
        <More
          title="History"
          onToggle={(e) => {
            const { open } = e.currentTarget;
            setShown((now) => ({ ...now, history: open }));
          }}
        >
          {shown.history && <FoodHistory {...fix} />}
        </More>
        {isTracked(food) && (
          <More
            title="How it is tracked"
            onToggle={(e) => {
              const { open } = e.currentTarget;
              setShown((now) => ({ ...now, tracking: open }));
            }}
          >
            {shown.tracking && (
              <Tracking
                scope="food"
                target={food.id}
                mode={food.mode}
                origin={food.origin}
                waits={waits}
                onTracked={onTracked}
              />
            )}
          </More>
        )}
      </div>
      <Link
        to={"/foods/" + encodeURIComponent(food.id)}
        className="inline-flex min-h-11 items-center justify-self-start font-semibold underline underline-offset-4"
      >
        More about {food.name}
      </Link>
    </div>
  );
}

/** What a change that has no answer yet would do. */
function changeWords({ body, saves }: Change) {
  if (saves.kind === "undo") return "taken back";
  if ("fraction" in body) return "set to a part of its package";
  if ("presence" in body && body.presence)
    return "set to " + LEVELS[String(body.presence)];
  if (body.action === "add" && !body.amount) return "marked as bought";
  if (body.action === "remove" && !body.amount) return "marked as used up";
  // With its state and package, because a food can have several.
  const amount = balanceWords({
    value: body.amount ?? "",
    unit: body.unit ?? "",
    state: body.state ?? "",
    basis: body.basis ?? "",
    estimated: false,
  });
  return body.action === "add"
    ? `raised by ${amount}`
    : body.action === "remove"
      ? `lowered by ${amount}`
      : `set to ${amount}`;
}

/** A change that was sent and has no answer. The food takes no other one before that. */
function Unsettled({ food, corrections, offline }: Control) {
  const change = corrections.entries[food.id]?.change;
  if (!change || corrections.sending.has(food.id)) return null;
  return (
    <div role="status" className="grid justify-items-start gap-2">
      <p className="font-semibold">
        It is not certain that {food.name} was {changeWords(change)}. No answer
        came.
      </p>
      <Button
        look="main"
        disabled={offline}
        onClick={() => void corrections.send(change)}
      >
        Try again
      </Button>
    </div>
  );
}

const wayOf = (food: StockedFood) =>
  (isTracked(food) ? "tracked " : "") + MODES[food.mode].toLowerCase();

/** What was chosen for the way in which the food was tracked before. */
function OtherWay(fix: Pick<Fix, "food" | "corrections">) {
  const { food, corrections } = fix;
  const { level, typed, exact } = corrections.entries[food.id] ?? {};
  if (isHeld(fix)) return null;
  const exactFor = exact?.fields.unit === "presence" ? "presence" : "quantity";
  const lost = {
    level: !!level && food.mode !== "presence",
    typed: !!typed && food.mode !== "quantity",
    exact: !!exact && food.mode !== exactFor,
  };
  const chosen = chosenWords({
    ...(lost.level && { level }),
    ...(lost.typed && { typed }),
    ...(lost.exact && { exact }),
  });
  if (!chosen) return null;
  return (
    <div role="status" className="grid justify-items-start gap-2">
      <p>
        {food.name} is {wayOf(food)} now, so{" "}
        <b className="font-semibold">{chosen}</b> was not saved.
      </p>
      <Button
        onClick={() =>
          corrections.edit(food.id, food.name, {
            ...(lost.level && { level: undefined }),
            ...(lost.typed && { typed: undefined }),
            ...(lost.exact && { exact: undefined }),
          })
        }
      >
        Discard
      </Button>
    </div>
  );
}

const PRESENCE: Place = { unit: "presence", state: "", basis: "" };

function Levels({ food, corrections, onLook, offline }: Control) {
  const entry = corrections.entries[food.id];
  const held = isHeld({ food, corrections });
  const { words } = lookOf(food);
  const balance = levelBalance(food);
  const version = balance?.version ?? 0;
  const chosen = entry?.level;
  const going =
    entry?.change?.saves.kind === "level" ? entry.change.saves.value : null;
  const marked =
    going ?? chosen?.value ?? (balance?.stale ? null : balance?.value);
  const busy = corrections.sending.has(food.id);
  const set = (value: LevelWord) =>
    void corrections.send(
      newChange(
        food,
        { action: "recalibrate", presence: value, version },
        { kind: "level", value },
      ),
    );
  return (
    <>
      {chosen && !held && (
        <Moved
          now={`${food.name} is ${words} now.`}
          unread={entry.refused === seenAs(PRESENCE, version)}
          onLook={onLook}
        >
          <div className="flex flex-wrap gap-2">
            <Button
              look="main"
              disabled={offline}
              onClick={() => set(chosen.value)}
            >
              Set to {LEVELS[chosen.value]}
            </Button>
            <Button
              onClick={() =>
                corrections.edit(food.id, food.name, { level: undefined })
              }
            >
              Discard
            </Button>
          </div>
        </Moved>
      )}
      <div
        role="group"
        aria-label={"How much there is: " + food.name}
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,3.5rem),1fr))] gap-1 md:gap-2"
      >
        {SET_LEVELS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={marked === value}
            aria-disabled={held || offline || undefined}
            onClick={() => !held && !offline && set(value)}
            className={
              "presses grid min-h-12 place-content-center justify-items-center rounded-lg border px-1 text-center text-xs font-semibold aria-disabled:cursor-not-allowed aria-disabled:border-dashed motion-safe:transition " +
              (marked === value
                ? "border-ink bg-ink text-page"
                : "border-edge bg-card not-aria-disabled:hover:bg-hover")
            }
          >
            {marked === value && <Tick className="size-4" />}
            {busy && going === value ? "Saving…" : LEVELS[value]}
          </button>
        ))}
      </div>
    </>
  );
}

/** The key of an amount for a food that had no balance to count. */
const NEW = "new";

function Amounts(fix: Control) {
  const { food, corrections } = fix;
  const typed = corrections.entries[food.id]?.typed ?? {};
  const first = typed[NEW];
  // Someone else counted it since.
  const now = first?.unit ? balanceAt(food, first) : undefined;
  return (
    <>
      {food.balances.map((balance) => {
        const place = placeOf(balance);
        return (
          <Amount
            key={place}
            {...fix}
            balance={balance}
            entry={typed[place]}
            name={place}
          />
        );
      })}
      {(!food.balances.length || first) && (
        <Amount {...fix} balance={now} entry={first} name={NEW} choosesUnit />
      )}
    </>
  );
}

/** One balance to count: a new amount, or none left. */
function Amount({
  food,
  corrections,
  onLook,
  offline,
  told,
  balance,
  entry,
  name,
  choosesUnit = false,
}: Control & {
  balance: Balance | undefined;
  entry: Typed | undefined;
  /** Of the entry, among those of this food. */
  name: string;
  choosesUnit?: boolean;
}) {
  const [remembered] = food.package_sizes;
  const start: Typed = balance
    ? { ...pick(balance), value: "", version: balance.version }
    : {
        // Only the unit of a package shows here, so a state or package of it is not saved.
        unit: remembered ? remembered.unit : "",
        state: "",
        basis: "",
        value: "",
        version: 0,
      };
  const { value, unit, state, basis, version } = entry ?? start;
  const place = { unit, state, basis };
  const current = balance?.version ?? 0;
  const kept = corrections.entries[food.id];
  const held = isHeld({ food, corrections });
  const going = kept?.change?.saves;
  const busy =
    corrections.sending.has(food.id) &&
    going?.kind === "typed" &&
    going.key === name;
  const [none, setNone] = useState(false);
  const moved = !!entry && version !== current;
  const unread = !!entry && !!unit && kept?.refused === seenAs(place, current);
  const others = food.balances.length > 1 || (choosesUnit && !!balance);
  // Two balances of one food would have the same names.
  const which = [stateWords(state), basis].filter(Boolean).join(", ");
  const about = others ? which || unitName(unit) : "";
  const edit = (next: Partial<Typed>) =>
    corrections.edit(food.id, food.name, {
      typed: { ...kept?.typed, [name]: { ...start, ...entry, ...next } },
    });
  const save = (amount: string) => {
    setNone(amount === "0");
    void corrections.send(
      newChange(
        food,
        { action: "recalibrate", amount, ...place, version: current },
        { kind: "typed", key: name },
      ),
    );
  };
  const lacks = !unit
    ? "Choose a unit and type how much there is."
    : !value.trim()
      ? "Type how much there is."
      : "";
  const wanted = value.trim() + (unit === "unit" ? "" : " " + unit);
  const nowWords = !balance
    ? ""
    : balance.stale
      ? NEEDS_COUNT
      : balanceWords(balance);
  return (
    <form
      aria-label={["Count " + food.name, about].filter(Boolean).join(", ")}
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!lacks && !held && !unread && !offline) save(value.trim());
      }}
    >
      {nowWords && !moved && (others || (!!balance?.stale && !told)) && (
        <p>{nowWords}</p>
      )}
      {(moved || unread) && !held && (
        <Moved
          now={
            nowWords
              ? `There is ${balance?.stale ? "stock that needs a count" : nowWords} now.`
              : `Nobody has counted it in ${unitName(baseUnit(unit))}.`
          }
          unread={unread}
          onLook={onLook}
        />
      )}
      <div className="flex flex-wrap items-end gap-2">
        <AmountInput
          label={["How much", about && "of " + about].filter(Boolean).join(" ")}
          className="min-w-28 flex-1 basis-28"
          autoComplete="off"
          disabled={held}
          value={value}
          unit={unit}
          onEdit={(next) => edit({ value: next })}
        />
        {choosesUnit ? (
          <Select
            label="Unit"
            className="min-w-28 flex-1 basis-28"
            disabled={held}
            value={unit}
            onChange={(e) => {
              const next = { ...place, unit: e.target.value };
              edit({ ...next, version: balanceAt(food, next)?.version ?? 0 });
            }}
          >
            <option value="">Choose a unit</option>
            {UNITS.map((each) => (
              <option key={each} value={each}>
                {unitName(each)}
              </option>
            ))}
          </Select>
        ) : (
          <span className="flex min-h-12 items-center">{unitName(unit)}</span>
        )}
      </div>
      {lacks && <p className="text-sm text-quiet">{lacks}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          look="main"
          disabled={!!lacks || held || unread || offline}
          busy={busy && !none && "Saving…"}
        >
          {moved && !lacks ? "Set to " + wanted : "Save"}
        </Button>
        {(balance || unit) && (
          <Button
            disabled={held || offline}
            busy={busy && none && "Saving…"}
            onClick={() => save("0")}
          >
            None left{about && <span className="sr-only">, {about}</span>}
          </Button>
        )}
        {entry && !held && (
          <Button
            onClick={() => {
              const { [name]: _, ...typed } = kept?.typed ?? {};
              corrections.edit(food.id, food.name, { typed });
            }}
          >
            Discard
          </Button>
        )}
      </div>
    </form>
  );
}

const pick = ({ unit, state, basis }: Place): Place => ({
  unit,
  state,
  basis,
});
