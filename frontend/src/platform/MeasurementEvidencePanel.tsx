import { useCallback, useEffect, useRef, useState } from "react";
import { stateWords } from "./foodState";
import { StateInput } from "./StateInput";
import { AmountFields } from "./editor/ReadingFields";
import type { Amount } from "./IngredientReview";
import { FoodPicker } from "./Catalog";
import { EstimatePolicy } from "./EstimatePolicy";
import {
  type Basis,
  type Convention,
  type Evidence,
  type EvidenceInput,
  type Provenance,
} from "./measurementApi";
import type { Body, Reply } from "./api";
import { useMode } from "./mode";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { Input, Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem } from "./parts/Section";
import { Failed, Loading } from "./parts/States";
import { amountWords } from "./recipe/amountWords";
import { CONVENTIONS, said } from "./recipe/line/HowWorkedOut";
import { Later } from "./recipe/line/Later";
import { useFocusLost } from "./useFocusLost";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import { focusInView } from "./steadyPage";

const measured = (value: string | null, unit: string | null): Amount => ({
  kind: "measured",
  value,
  unit,
  min: null,
  max: null,
  approximate: false,
});
const initial = () =>
  ({
    food: "",
    food_id: null as string | null,
    state: "",
    form: "",
    convention: "us_customary" as Convention,
    context: "",
    source: "",
    unit_kind: null as "item" | "package" | null,
    package_size: null as Amount | null,
    basis: "consumption" as Basis,
    from_amount: measured(null, null),
    to_amount: measured(null, null),
    certainty: "exact" as "exact" | "estimated",
    provenance: "measured" as Provenance,
    supersedes: null as string | null,
  }) satisfies EvidenceInput;

const named = (row: Evidence) => row.food.trim().toLowerCase();
const stateOf = (row: Evidence) => (row.state ?? "").trim().toLowerCase();
/** Whether two measurements are of one food, measured in one way. A typed name can be of a known food. */
const isOfTheSame = (a: Evidence, b: Evidence) =>
  // The server gives a typed name the form of its food, so only two known foods can differ in it.
  (a.food_id && b.food_id
    ? a.food_id === b.food_id && (a.form ?? "") === (b.form ?? "")
    : named(a) === named(b)) &&
  stateOf(a) === stateOf(b) &&
  a.basis === b.basis &&
  // What one onion weighs says nothing of a cup of them.
  (a.unit_kind ?? null) === (b.unit_kind ?? null);

const BASES = [
  ["purchase", "Purchase"],
  ["consumption", "Consumption"],
  ["usable", "Usable"],
] as const;
const options = (all: ReadonlyArray<readonly [string, string]>) =>
  all.map(([value, name]) => (
    <option key={value} value={value}>
      {name}
    </option>
  ));

/** What the household measured or looked up about its foods, and how far estimates are trusted. */
export function MeasurementEvidencePanel() {
  return (
    <div className="grid gap-2">
      <Later title="Household estimate policy">
        <EstimatePolicy />
      </Later>
      <Later title="Food measurement evidence">
        <FoodEvidence />
      </Later>
    </div>
  );
}

function FoodEvidence() {
  const [entries, setEntries] = useState<Evidence[] | null>(null);
  const [candidates, setCandidates] = useState<
    Reply<"CandidateList">["candidates"]
  >([]);
  const [failed, setFailed] = useState("");
  const [form, setForm] = useState(initial);
  /** Whether it counts only where a plan names its context. */
  const [limited, setLimited] = useState(false);
  const saved = useRef<HTMLUListElement>(null);
  const [message, setMessage] = useState("");
  const { read, write, run, busy, error } = usePanelRequest();
  const { dev } = useMode();
  const top = useRef<HTMLFormElement>(null);
  const load = useCallback(async () => {
    setFailed("");
    try {
      const [recorded, suggested] = await Promise.all([
        read<Reply<"EvidenceList">>("/measurements/evidence"),
        read<Reply<"CandidateList">>("/measurements/candidates"),
      ]);
      if (!recorded) return;
      setEntries(recorded.evidence);
      setCandidates(suggested?.candidates ?? []);
    } catch (e) {
      setFailed(errorText(e));
    }
  }, [read]);
  useEffect(() => void load(), [load]);

  const open = (next: typeof form) => {
    setForm(next);
    setLimited(!!next.context);
  };
  const correcting = (row: Evidence): typeof form => ({
    food: row.food,
    food_id: row.food_id ?? null,
    state: row.state,
    form: row.form ?? "",
    convention: row.convention,
    context: row.context,
    source: row.source,
    from_amount: row.from_amount,
    to_amount: row.to_amount,
    certainty: row.certainty,
    provenance: row.provenance,
    basis: row.basis,
    unit_kind: row.unit_kind ?? null,
    package_size: row.package_size ?? null,
    supersedes: row.id,
  });
  const canCountEverywhere = (row: Evidence) =>
    !!row.context && !row.unassigned && row.provenance !== "accepted_estimate";
  /** With two that disagree every recipe would say “Not sure”. */
  const hasOther = (row: Evidence) =>
    canCountEverywhere(row) &&
    !!entries?.some(
      (each) =>
        !each.context &&
        !each.unassigned &&
        each.provenance !== "accepted_estimate" &&
        isOfTheSame(each, row),
    );
  const countEverywhere = (row: Evidence) =>
    run(async () => {
      setMessage("");
      const sent = { ...correcting(row), context: "" };
      try {
        if (!(await write("/measurements/evidence", "POST", sent))) return;
      } catch (e) {
        // Someone corrected it meanwhile, and the list then says how.
        if (whyRefused(e)?.stale) await load();
        throw e;
      }
      if (form.supersedes === row.id) open(initial());
      setMessage(`Your weight of ${row.food} counts in every recipe now.`);
      await load();
    });

  const text = (
    label: string,
    name: "form" | "context" | "source",
    required = false,
  ) => (
    <Input
      label={label}
      required={required}
      disabled={busy}
      value={form[name]}
      onChange={(e) => setForm({ ...form, [name]: e.target.value })}
    />
  );
  return (
    <section
      aria-label="Food measurement evidence"
      className="grid min-w-0 gap-4"
    >
      <p>
        Record a measurement or reviewed reference for this household.
        Confirming an estimate creates no new physical measurement.
      </p>
      <form
        ref={top}
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            setMessage("");
            const sent = { ...form, context: limited ? form.context : "" };
            if (!(await write("/measurements/evidence", "POST", sent))) return;
            open(initial());
            setMessage("Evidence saved.");
            await load();
          });
        }}
      >
        <fieldset className="grid gap-4">
          <legend className="float-left font-semibold">
            {form.supersedes ? "Correct evidence" : "New evidence"}
          </legend>
          {/* The button stays outside, so that it keeps the focus while it saves. */}
          <fieldset disabled={busy} className="grid gap-4">
            <Input
              label="Food"
              required
              value={form.food}
              onChange={(e) =>
                setForm({ ...form, food: e.target.value, food_id: null })
              }
            />
            <More title="Choose catalog identity">
              <FoodPicker
                initial={form.food}
                onSelect={(food) => {
                  if (!food.relationship)
                    setForm({
                      ...form,
                      food: food.name,
                      food_id: food.id,
                      form: food.form,
                    });
                }}
              />
            </More>
            <StateInput
              label="State"
              disabled={busy}
              value={form.state}
              onChange={(state) => setForm({ ...form, state })}
            />
            {text("Required form", "form")}
            <Select
              label="Convention"
              value={form.convention}
              onChange={(e) =>
                setForm({ ...form, convention: e.target.value as Convention })
              }
            >
              {options(Object.entries(CONVENTIONS))}
            </Select>
            <Select
              label="Evidence basis"
              value={form.basis}
              onChange={(e) =>
                setForm({ ...form, basis: e.target.value as Basis })
              }
            >
              {options(BASES)}
            </Select>
            <Checkbox
              checked={limited}
              onChange={(e) => setLimited(e.target.checked)}
            >
              Only in plans that name it
            </Checkbox>
            {limited && text("Name in the plan", "context", true)}
            {text("Source", "source", true)}
            <div className="grid gap-3">
              <AmountFields
                label="From amount"
                amount={form.from_amount}
                allowSum={false}
                onChange={(v) => setForm({ ...form, from_amount: v })}
              />
              <AmountFields
                label="To amount"
                amount={form.to_amount}
                allowSum={false}
                onChange={(v) => setForm({ ...form, to_amount: v })}
              />
            </div>
            <Select
              label="Custom unit meaning"
              value={form.unit_kind ?? ""}
              onChange={(e) =>
                setForm({
                  ...form,
                  unit_kind: (e.target.value || null) as typeof form.unit_kind,
                })
              }
            >
              <option value="">Unspecified</option>
              <option value="item">Individual item</option>
              <option value="package">Package</option>
            </Select>
            <Checkbox
              checked={!!form.package_size}
              onChange={(e) =>
                setForm({
                  ...form,
                  package_size: e.target.checked ? measured(null, null) : null,
                })
              }
            >
              Identify package size
            </Checkbox>
            {form.package_size && (
              <AmountFields
                label="Package size"
                amount={form.package_size}
                allowSum={false}
                onChange={(v) => setForm({ ...form, package_size: v })}
              />
            )}
            <Select
              label="Provenance"
              value={form.provenance}
              onChange={(e) => {
                const provenance = e.target.value as Provenance;
                setForm({
                  ...form,
                  provenance,
                  certainty:
                    provenance === "derived" ||
                    provenance === "accepted_estimate"
                      ? "estimated"
                      : form.certainty,
                });
              }}
            >
              <option value="measured">Measured</option>
              <option value="reviewed_reference">Reviewed reference</option>
              <option value="derived">Derived estimate</option>
              <option value="accepted_estimate">Accepted estimate</option>
            </Select>
            <Select
              label="Certainty"
              value={form.certainty}
              onChange={(e) =>
                setForm({
                  ...form,
                  certainty: e.target.value as typeof form.certainty,
                })
              }
            >
              <option value="exact">Exact</option>
              <option value="estimated">Estimated</option>
            </Select>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" look="main" busy={busy && "Working…"}>
              Save evidence
            </Button>
            {form.supersedes && (
              <Button disabled={busy} onClick={() => open(initial())}>
                Cancel correction
              </Button>
            )}
          </div>
        </fieldset>
      </form>
      {error && <Problem>{error}</Problem>}
      {message && <p role="status">{message}</p>}
      {!!candidates.length && (
        <More title="Recipe equivalence candidates">
          <p>
            Recipe statements are grouped by known source family. They do not
            establish a physical measurement.
          </p>
          <ul className="grid gap-3">
            {candidates.map((c) => (
              <li key={c.id}>
                {[
                  c.food,
                  stateWords(c.state),
                  `${said(c.from_amount)} = ${said(c.to_amount)}`,
                  c.form,
                  c.evidence_state,
                  c.convention && CONVENTIONS[c.convention],
                  c.context,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                <ul className="list-disc pl-5">
                  {c.sources.map((source, i) => (
                    <li key={i}>
                      {source.title} · {source.source}
                      {dev && " · revision " + source.revision_id}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </More>
      )}
      {failed && (
        <Failed title="The list could not load." onRetry={() => void load()}>
          <p>{failed}</p>
        </Failed>
      )}
      {!entries && !failed && <Loading words="Loading what was recorded…" />}
      {entries && !entries.length && (
        <p className="text-quiet">Nothing is recorded yet.</p>
      )}
      <ul
        ref={saved}
        tabIndex={-1}
        aria-label="Saved measurements"
        className="grid gap-3"
      >
        {entries?.map((row) => (
          <li key={row.id}>
            <Card className="grid justify-items-start gap-2 p-4">
              <p>
                {[
                  row.food,
                  stateWords(row.state),
                  `${amountWords(row.from_amount)} = ${amountWords(row.to_amount)}`,
                  row.certainty,
                  row.source,
                  // An accepted estimate counts in no plan. Its context is the line it was accepted for.
                  row.provenance === "accepted_estimate"
                    ? row.context
                    : row.context && `Only in plans that name “${row.context}”`,
                  hasOther(row) &&
                    "Another weight of this food counts in every recipe",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {row.unassigned &&
                  " · Counts for no food since its foods were split. Correct it to use it again."}
              </p>
              <Button
                disabled={busy}
                aria-label={"Correct evidence for " + row.food}
                onClick={() => {
                  open(correcting(row));
                  // The form is above the list, so the cook is taken to it.
                  top.current?.querySelector("input")?.focus();
                }}
              >
                Correct evidence
              </Button>
              {canCountEverywhere(row) && !hasOther(row) && (
                <CountEverywhere
                  food={row.food}
                  busy={busy}
                  onPress={() => void countEverywhere(row)}
                  onGone={() => focusInView(saved.current)}
                />
              )}
            </Card>
          </li>
        ))}
      </ul>
      <AccountingUnit />
    </section>
  );
}

/** It is gone once it is done, and `onGone` then takes the focus. */
function CountEverywhere({
  food,
  busy,
  onPress,
  onGone,
}: {
  food: string;
  busy: boolean;
  onPress: () => void;
  onGone: () => void;
}) {
  const box = useFocusLost<HTMLDivElement>(onGone);
  return (
    <div ref={box}>
      <Button
        disabled={busy}
        focusableWhenDisabled
        aria-label={"Use in every recipe: " + food}
        onClick={onPress}
      >
        Use in every recipe
      </Button>
    </div>
  );
}

/** The unit in which stock counts a food. */
function AccountingUnit() {
  const { write, run, busy, error } = usePanelRequest();
  const [food, setFood] = useState("");
  const [foodId, setFoodId] = useState<string | null>(null);
  const [state, setState] = useState("");
  const [basis, setBasis] = useState<Basis>("consumption");
  const [unit, setUnit] = useState("");
  const [saved, setSaved] = useState(false);
  return (
    <form
      className="grid gap-4 border-t border-line pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          setSaved(false);
          const done = await write("/measurements/accounting", "POST", {
            food,
            food_id: foodId,
            state,
            basis,
            unit,
          } satisfies Body<"AccountingPreference">);
          if (done) setSaved(true);
        });
      }}
    >
      <fieldset disabled={busy} className="grid gap-4">
        <legend className="float-left font-semibold">
          Food accounting preference
        </legend>
        <Input
          label="Accounting food"
          required
          value={food}
          onChange={(e) => {
            setFood(e.target.value);
            setFoodId(null);
          }}
        />
        <More title="Choose accounting food identity">
          <FoodPicker
            initial={food}
            onSelect={(selected) => {
              if (!selected.relationship) {
                setFood(selected.name);
                setFoodId(selected.id);
              }
            }}
          />
        </More>
        <StateInput
          label="Accounting state"
          value={state}
          onChange={setState}
        />
        <Select
          label="Accounting basis"
          value={basis}
          onChange={(e) => setBasis(e.target.value as Basis)}
        >
          {options(BASES)}
        </Select>
        <Input
          label="Accounting unit"
          required
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
        />
      </fieldset>
      <Button
        type="submit"
        className="justify-self-start"
        busy={busy && "Saving…"}
      >
        Save accounting unit
      </Button>
      {error && <Problem>{error}</Problem>}
      {saved && <p role="status">Accounting unit saved.</p>}
    </form>
  );
}
