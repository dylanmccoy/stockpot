import { Button } from "../parts/Button";
import { stateField, typedState } from "../foodState";
import { Checkbox } from "../parts/Checkbox";
import { AmountInput, Input, Select } from "../parts/Field";
import { exact as exactly, readable } from "../readableAmount";
import type { Body } from "../api";
import { LEVELS } from "../stockLevels";
import { ACTIONS, exactWords, isHeld, Moved, type Fix } from "./Fix";
import { newChange, newPart, seenAs, type Exact } from "./useCorrections";
import { balanceAt, baseUnit, levelBalance, packagePart, UNITS } from "./units";
import { balanceWords, placeOf, unitName, type Place } from "./words";

const DOES: Record<Exact["action"], string> = {
  recalibrate: "Set to",
  add: "Add",
  remove: "Remove",
};
const PARTS: Array<
  [name: string, fraction: Body<"Recalibrate">["fraction"], quarters: number]
> = [
  ["Full", "1", 4],
  ["Three quarters", "3/4", 3],
  ["Half", "1/2", 2],
  ["Quarter", "1/4", 1],
  ["Empty", "0", 0],
];
const SIZE = /^\d+(?:\.\d+)?$/;

/** Every field of a change of stock, for what one press cannot say. */
export function ExactChange(fix: Fix) {
  const { food, corrections, onLook } = fix;
  const byLevel = food.mode === "presence";
  const kept = corrections.entries[food.id];
  // What was filled in for another way of tracking is told above.
  const entry =
    kept?.exact && (kept.exact.fields.unit === "presence") === byLevel
      ? kept.exact
      : undefined;
  const balanceOf = (place: Place) =>
    byLevel ? levelBalance(food) : balanceAt(food, place);
  const [balance] = food.balances;
  const [remembered] = food.package_sizes;
  const place: Place = byLevel
    ? { unit: "presence", state: "", basis: "" }
    : (balance ?? remembered ?? { unit: "", state: "", basis: "" });
  const levelled = levelBalance(food);
  const start: Exact = {
    action: "recalibrate",
    amount: "",
    size: "",
    unit: place.unit,
    state: place.state,
    basis: place.basis,
    level: (levelled?.stale ? "" : (levelled?.value ?? "")) as Exact["level"],
    estimated: false,
    reason: "",
  };
  const fields = entry?.fields ?? start;
  const now = balanceOf(fields);
  const version = now?.version ?? 0;
  const { action, amount, unit, state, basis, level, estimated } = fields;
  const reason = fields.reason.trim() ? fields.reason : null;
  const held = isHeld(fix);
  const busy =
    corrections.sending.has(food.id) && kept?.change?.saves.kind === "exact";
  const moved = !!entry && entry.version !== version;
  const unread = !!entry && !!unit && kept?.refused === seenAs(fields, version);

  const edit = (next: Partial<Exact>) => {
    const after = { ...fields, ...next };
    const elsewhere =
      placeOf({ ...after, unit: baseUnit(after.unit) }) !==
      placeOf({ ...fields, unit: baseUnit(fields.unit) });
    corrections.edit(food.id, food.name, {
      exact: {
        fields: after,
        version:
          entry && !elsewhere
            ? entry.version
            : (balanceOf(after)?.version ?? 0),
      },
    });
  };
  const setsLevel = byLevel && action === "recalibrate";
  const lacks = byLevel
    ? setsLevel && !level
      ? "Choose a level."
      : ""
    : !amount.trim()
      ? "Type an amount."
      : !unit
        ? "Choose a unit."
        : "";
  const sizes = food.package_sizes.filter(
    (size) => placeOf(size) === placeOf({ ...fields, unit: baseUnit(unit) }),
  );
  // One with the same spelling comes first, as on the server.
  const known =
    sizes.find((size) => size.state === state && size.basis === basis) ??
    sizes[0];
  const save = () => {
    const body = byLevel
      ? {
          version,
          action,
          ...(setsLevel && level ? { presence: level } : { unit: "presence" }),
          estimated,
          reason,
        }
      : {
          version,
          action,
          unit,
          state,
          basis,
          // A balance reads rounded, so removing what it shows removes all of it.
          amount:
            action === "remove" && now?.unit === unit
              ? exactly(amount, now.value, unit)
              : amount.trim(),
          estimated,
          reason,
        };
    void corrections.send(newChange(food, body, { kind: "exact" }));
  };

  return (
    <form
      aria-label={"Exact change: " + food.name}
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!lacks && !held && !unread) save();
      }}
    >
      {(moved || unread) && !held && (
        <Moved
          now={
            now
              ? `There is ${now.stale ? "stock that needs a count" : balanceWords(now)} now.`
              : "Nobody has counted it like this."
          }
          unread={unread}
          onLook={onLook}
        />
      )}
      {food.balances.length > 1 && (
        <Select
          label="Which stock"
          disabled={held}
          value={now ? placeOf(now) : ""}
          onChange={(e) => {
            const chosen = food.balances.find(
              (each) => placeOf(each) === e.target.value,
            );
            if (chosen)
              edit({
                unit: chosen.unit,
                state: chosen.state,
                basis: chosen.basis,
              });
          }}
        >
          {!now && <option value="">Something else</option>}
          {food.balances.map((each) => (
            <option key={placeOf(each)} value={placeOf(each)}>
              {balanceWords(each)}
              {each.stale ? ", needs a count" : ""}
            </option>
          ))}
        </Select>
      )}
      <Select
        label="What happened"
        disabled={held}
        value={action}
        onChange={(e) => edit({ action: e.target.value as Exact["action"] })}
      >
        {Object.entries(ACTIONS).map(([value, words]) => (
          <option key={value} value={value}>
            {words}
          </option>
        ))}
      </Select>
      {setsLevel && (
        <Select
          label="Level"
          disabled={held}
          value={level}
          onChange={(e) => edit({ level: e.target.value as Exact["level"] })}
        >
          <option value="">Choose a level</option>
          {Object.entries(LEVELS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </Select>
      )}
      {!byLevel && (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <AmountInput
              label="Amount"
              className="min-w-28 flex-1 basis-28"
              autoComplete="off"
              disabled={held}
              value={amount}
              unit={unit}
              onEdit={(value) => edit({ amount: value })}
            />
            <Select
              label="Unit"
              className="min-w-28 flex-1 basis-28"
              disabled={held}
              value={unit}
              onChange={(e) => edit({ unit: e.target.value })}
            >
              <option value="">Choose a unit</option>
              {UNITS.map((each) => (
                <option key={each} value={each}>
                  {unitName(each)}
                </option>
              ))}
            </Select>
          </div>
          <Input
            label="Food state"
            placeholder="Such as drained"
            autoComplete="off"
            maxLength={100}
            disabled={held}
            value={stateField(state)}
            onChange={(e) => edit({ state: typedState(e.target.value) })}
          />
          <Input
            label="Package"
            placeholder="Such as 400 g can"
            autoComplete="off"
            maxLength={100}
            disabled={held}
            value={basis}
            onChange={(e) => edit({ basis: e.target.value })}
          />
          {action === "recalibrate" && known && (
            <Parts
              title={`A package of ${readable(known.size, known.unit)} ${unitName(known.unit)}, saved at once`}
              off={held || unread}
              label={(name) => name + " package"}
              onPick={([, fraction]) =>
                void corrections.send(
                  newPart(food, {
                    version,
                    unit: known.unit,
                    state,
                    basis,
                    fraction,
                    default_version: known.version,
                  }),
                )
              }
            />
          )}
          {action === "recalibrate" && (
            <>
              <Input
                label="Size of a full package"
                hint={
                  unit
                    ? `In ${unitName(unit)}. Then say how much of it is left.`
                    : "Choose a unit first. Then say how much of it is left."
                }
                inputMode="decimal"
                autoComplete="off"
                maxLength={24}
                disabled={held}
                value={fields.size}
                onChange={(e) => edit({ size: e.target.value })}
              />
              {SIZE.test(fields.size.trim()) && (
                <Parts
                  title="How much of it is left"
                  off={held}
                  label={(name) => name}
                  onPick={([, , quarters]) =>
                    edit({
                      amount: packagePart(fields.size.trim(), quarters),
                      estimated: true,
                    })
                  }
                />
              )}
            </>
          )}
        </>
      )}
      <Checkbox
        disabled={held}
        checked={estimated}
        onChange={(e) => edit({ estimated: e.target.checked })}
      >
        This is an estimate
      </Checkbox>
      <Input
        label="Reason"
        placeholder="Optional"
        autoComplete="off"
        maxLength={500}
        disabled={held}
        value={fields.reason}
        onChange={(e) => edit({ reason: e.target.value })}
      />
      {lacks && <p className="text-sm text-quiet">{lacks}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          look="main"
          disabled={!!lacks || held || unread}
          busy={busy && "Saving…"}
        >
          {moved && !lacks
            ? byLevel && !setsLevel
              ? DOES[action]
              : `${DOES[action]} ${exactWords(fields)}`
            : "Save change"}
        </Button>
        {entry && !held && (
          <Button
            onClick={() =>
              corrections.edit(food.id, food.name, { exact: undefined })
            }
          >
            Discard
          </Button>
        )}
      </div>
    </form>
  );
}

function Parts({
  title,
  off,
  label,
  onPick,
}: {
  title: string;
  off: boolean;
  label: (name: string) => string;
  onPick: (part: (typeof PARTS)[number]) => void;
}) {
  return (
    <fieldset className="grid gap-1">
      <legend className="font-semibold">{title}</legend>
      <div className="flex flex-wrap gap-2">
        {PARTS.map((part) => (
          <Button key={part[1]} disabled={off} onClick={() => onPick(part)}>
            {label(part[0])}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}
