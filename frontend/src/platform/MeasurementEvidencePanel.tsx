import { useState } from "react";
import { typedAmount } from "./readableAmount";
import { request, RequestError } from "./api";
import { AmountFields, type Amount } from "./IngredientReview";
import { FoodPicker } from "./Catalog";
import {
  listCandidates,
  listEvidence,
  useMeasurementSession,
  useSaveAccounting,
  useSaveEvidence,
  useSavePolicy,
  type Basis,
  type Candidate,
  type Convention,
  type Evidence,
  type Provenance,
} from "./measurementApi";

const measured = (value: string | null, unit: string | null): Amount => ({
  kind: "measured",
  value,
  unit,
  min: null,
  max: null,
  approximate: false,
});
const initial = () => ({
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
});

export function MeasurementEvidencePanel({
  onUnauthorized,
}: {
  onUnauthorized: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [trusted, setTrusted] = useState<boolean | null>(null);
  const [entries, setEntries] = useState<Evidence[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [form, setForm] = useState(initial);
  const [food, setFood] = useState("");
  const [foodId, setFoodId] = useState<string | null>(null);
  const [state, setState] = useState("");
  const [basis, setBasis] = useState<Basis>("consumption");
  const [unit, setUnit] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const saveEvidence = useSaveEvidence();
  const saveAccounting = useSaveAccounting();
  const savePolicy = useSavePolicy();
  const alive = useMeasurementSession();
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (e) {
      if (e instanceof RequestError && e.status === 401 && alive())
        onUnauthorized();
      if (alive())
        setMessage(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    const [rows, candidates] = await Promise.all([
      listEvidence(),
      listCandidates(),
    ]);
    if (alive()) {
      setEntries(rows);
      setCandidates(candidates ?? []);
    }
  }
  return (
    <section aria-label="Food measurement evidence">
      <button
        type="button"
        aria-expanded={policyOpen}
        disabled={busy}
        onClick={() => {
          setPolicyOpen(!policyOpen);
          if (!policyOpen) {
            setTrusted(null);
            void perform(async () => {
              const policy = await request<{ enabled: boolean }>(
                "/preferences/trusted-estimates",
              );
              if (alive()) setTrusted(policy.enabled);
            });
          }
        }}
      >
        Household estimate policy
      </button>
      {policyOpen && trusted !== null && (
        <fieldset disabled={busy}>
          <legend>Household estimate policy</legend>
          <label>
            <input
              type="checkbox"
              checked={trusted}
              onChange={(e) => setTrusted(e.target.checked)}
            />{" "}
            Trust estimated deductions
          </label>
          <p>
            Trusted estimates may be deducted without individual confirmation.
            Recorded amounts remain estimated.
          </p>
          <button
            type="button"
            onClick={() =>
              void perform(async () => {
                await savePolicy({ enabled: trusted });
                if (alive()) setMessage("Estimate policy saved.");
              })
            }
          >
            Save estimate policy
          </button>
        </fieldset>
      )}
      <button
        type="button"
        aria-expanded={open}
        disabled={busy}
        onClick={() => {
          setOpen(!open);
          if (!open) void perform(reload);
        }}
      >
        Food measurement evidence
      </button>
      {open && (
        <>
          <p>
            Record a measurement or reviewed reference for this household.
            Confirming an estimate creates no new physical measurement.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void perform(async () => {
                await saveEvidence(form);
                if (!alive()) return;
                setForm(initial());
                setMessage("Evidence saved.");
                try {
                  await reload();
                } catch (error) {
                  if (error instanceof RequestError && error.status === 401)
                    throw error;
                  if (alive())
                    setMessage(
                      "Evidence saved. Could not refresh the list. Reopen it to try again.",
                    );
                }
              });
            }}
          >
            <fieldset disabled={busy}>
              <legend>
                {form.supersedes ? "Correct evidence" : "New evidence"}
              </legend>
              <label>
                Food
                <input
                  required
                  value={form.food}
                  onChange={(e) =>
                    setForm({ ...form, food: e.target.value, food_id: null })
                  }
                />
              </label>
              <details>
                <summary>Choose catalog identity</summary>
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
              </details>
              <label>
                State
                <input
                  value={form.state}
                  onChange={(e) => setForm({ ...form, state: e.target.value })}
                />
              </label>
              <label>
                Required form
                <input
                  value={form.form}
                  onChange={(e) => setForm({ ...form, form: e.target.value })}
                />
              </label>
              <label>
                Convention
                <select
                  value={form.convention}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      convention: e.target.value as Convention,
                    })
                  }
                >
                  <option value="us_customary">US customary</option>
                  <option value="metric">Metric</option>
                  <option value="uk">UK imperial</option>
                </select>
              </label>
              <label>
                Evidence basis
                <select
                  value={form.basis}
                  onChange={(e) =>
                    setForm({ ...form, basis: e.target.value as Basis })
                  }
                >
                  <option value="purchase">Purchase</option>
                  <option value="consumption">Consumption</option>
                  <option value="usable">Usable</option>
                </select>
              </label>
              <label>
                Context
                <input
                  required
                  value={form.context}
                  onChange={(e) =>
                    setForm({ ...form, context: e.target.value })
                  }
                />
              </label>
              <label>
                Source
                <input
                  required
                  value={form.source}
                  onChange={(e) => setForm({ ...form, source: e.target.value })}
                />
              </label>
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
              <label>
                Custom unit meaning
                <select
                  value={form.unit_kind ?? ""}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      unit_kind: (e.target.value ||
                        null) as typeof form.unit_kind,
                    })
                  }
                >
                  <option value="">Unspecified</option>
                  <option value="item">Individual item</option>
                  <option value="package">Package</option>
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={!!form.package_size}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      package_size: e.target.checked
                        ? measured(null, null)
                        : null,
                    })
                  }
                />{" "}
                Identify package size
              </label>
              {form.package_size && (
                <AmountFields
                  label="Package size"
                  amount={form.package_size}
                  allowSum={false}
                  onChange={(v) => setForm({ ...form, package_size: v })}
                />
              )}
              <label>
                Provenance
                <select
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
                </select>
              </label>
              <label>
                Certainty
                <select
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
                </select>
              </label>
              <button>Save evidence</button>
              {form.supersedes && (
                <button type="button" onClick={() => setForm(initial())}>
                  Cancel correction
                </button>
              )}
            </fieldset>
          </form>
          {!!candidates.length && (
            <details>
              <summary>Recipe equivalence candidates</summary>
              <p>
                Recipe statements are grouped by known source family. They do
                not establish a physical measurement.
              </p>
              <ul>
                {candidates.map((c) => (
                  <li key={c.id}>
                    {c.food} · {c.state} ·{" "}
                    {typedAmount(c.from_amount.value ?? "")}{" "}
                    {c.from_amount.unit} ={" "}
                    {typedAmount(c.to_amount.value ?? "")} {c.to_amount.unit}·{" "}
                    {[c.form, c.evidence_state, c.convention, c.context]
                      .filter(Boolean)
                      .join(" · ")}
                    <ul>
                      {c.sources.map((source, i) => (
                        <li key={i}>
                          {source.title} · {source.source} · revision{" "}
                          {source.revision_id}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <ul>
            {entries.map((row) => (
              <li key={row.id}>
                {row.food} · {row.state} ·{" "}
                {typedAmount(row.from_amount.value ?? "")}{" "}
                {row.from_amount.unit} ={" "}
                {typedAmount(row.to_amount.value ?? "")} {row.to_amount.unit}·{" "}
                {row.certainty} · {row.source} · {row.context}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setForm({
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
                    })
                  }
                >
                  Correct evidence
                </button>
              </li>
            ))}
          </ul>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void perform(async () => {
                const data = { food, food_id: foodId, state, basis, unit };
                await saveAccounting(data);
                if (alive()) setMessage("Accounting unit saved.");
              });
            }}
          >
            <fieldset disabled={busy}>
              <legend>Food accounting preference</legend>
              <label>
                Accounting food
                <input
                  required
                  value={food}
                  onChange={(e) => {
                    setFood(e.target.value);
                    setFoodId(null);
                  }}
                />
              </label>
              <details>
                <summary>Choose accounting food identity</summary>
                <FoodPicker
                  initial={food}
                  onSelect={(selected) => {
                    if (!selected.relationship) {
                      setFood(selected.name);
                      setFoodId(selected.id);
                    }
                  }}
                />
              </details>
              <label>
                Accounting state
                <input
                  value={state}
                  onChange={(e) => setState(e.target.value)}
                />
              </label>
              <label>
                Accounting basis
                <select
                  value={basis}
                  onChange={(e) => setBasis(e.target.value as Basis)}
                >
                  <option value="purchase">Purchase</option>
                  <option value="consumption">Consumption</option>
                  <option value="usable">Usable</option>
                </select>
              </label>
              <label>
                Accounting unit
                <input
                  required
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                />
              </label>
              <button>Save accounting unit</button>
            </fieldset>
          </form>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
