import { useState } from "react";
import { FoodPicker, type Food } from "./Catalog";
import type { Line } from "./api";
import { usePanelRequest } from "./usePanelRequest";

export type Amount = {
  kind: "measured" | "to_taste" | "as_needed" | "unspecified";
  value: string | null;
  min: string | null;
  max: string | null;
  unit: string | null;
  source_unit?: string | null;
  approximate: boolean;
  sum?: Amount[] | null;
};
type PackageAmount = Amount & { package?: PackageAmount | null };
type MeasurementEvidence = {
  amount: Amount;
  basis?: "purchase" | "consumption" | "usable";
  state?: string;
  convention?: "us_customary" | "metric" | "uk" | null;
  context?: string;
  source?: string;
  source_family?: string | null;
  certainty?: "exact" | "estimated";
};
type Choice = {
  id?: string | null;
  food: string;
  food_id?: string | null;
  substitution?: {
    relation_id: string | null;
    requested_food: string;
    requested_form?: string | null;
    requested_amount: Amount;
    quantity_factor: string;
  } | null;
  satisfaction?: {
    relation_id: string | null;
    requested_food: string;
    requested_form?: string | null;
  } | null;
  selection_evidence?: {
    suggestion: string | null;
    alternatives: string[] | null;
  } | null;
  amount: Amount;
  package: PackageAmount | null;
  per_item?: Amount | null;
  unit_kind?: "item" | "package" | null;
  additional?: Array<Amount & { purpose: string }>;
  equivalents?: MeasurementEvidence[];
  yield?: MeasurementEvidence | null;
  state?: string;
  basis?: "purchase" | "consumption" | "usable";
  size: string | null;
  preparation: string[];
  form_constraint: string | null;
  purpose: string | null;
  notes: string | null;
};
type Requirement = {
  id?: string | null;
  choices: Choice[];
  optional: boolean;
  divided: boolean;
};
export type Interpretation = {
  parser_version?: string | null;
  needs_review?: boolean;
  source_text?: string | null;
  requirements: Requirement[];
  unresolved: string[];
  /** The server chose its foods from the wording, and nobody has confirmed them. */
  automatic?: boolean | null;
};

const unspecified = (): Amount => ({
  kind: "unspecified",
  value: null,
  min: null,
  max: null,
  unit: null,
  approximate: false,
});
function amountLabel(amount: Amount): string {
  if (amount.sum) return amount.sum.map(amountLabel).join(" + ");
  const value =
    amount.value ??
    (amount.min && amount.max ? amount.min + "–" + amount.max : amount.kind);
  return [
    amount.approximate ? "about" : "",
    value,
    amount.source_unit ?? amount.unit ?? "",
  ]
    .filter(Boolean)
    .join(" ");
}
function multiplyAmount(amount: Amount, factor: string): Amount {
  if (amount.sum)
    return {
      ...amount,
      sum: amount.sum.map((term) => multiplyAmount(term, factor)),
    };
  const fraction = (s: string): [bigint, bigint] => {
    if (s.length > 40 || !/^\d+(?:\.\d+|\/\d+)?$/.test(s))
      throw new Error("Invalid amount");
    const [whole, denominator] = s.split("/");
    const [a, b = ""] = whole.split(".");
    const n = BigInt(a + b),
      d = denominator ? BigInt(denominator) : 10n ** BigInt(b.length);
    if (n <= 0n || d <= 0n) throw new Error("Invalid amount");
    return [n, d];
  };
  if (amount.value === null) {
    if (amount.min === null || amount.max === null)
      throw new Error("Missing range");
    const [min, minDen] = fraction(amount.min),
      [max, maxDen] = fraction(amount.max);
    if (min * maxDen > max * minDen) throw new Error("Reversed range");
  }
  function multiply(value: string | null): string | null {
    if (value === null) return null;
    const [a, b] = fraction(value),
      [c, d] = fraction(factor);
    const gcd = (x: bigint, y: bigint): bigint => (y ? gcd(y, x % y) : x);
    const n = a * c,
      den = b * d,
      divisor = gcd(n, den);
    const result =
      den / divisor === 1n
        ? String(n / divisor)
        : String(n / divisor) + "/" + String(den / divisor);
    if (result.length > 40)
      throw new Error("Amount exceeds supported precision");
    return result;
  }
  return {
    ...amount,
    value: multiply(amount.value),
    min: multiply(amount.min),
    max: multiply(amount.max),
  };
}

function PackageFields({
  amount,
  onChange,
  depth = 0,
}: {
  amount: PackageAmount;
  onChange: (amount: PackageAmount) => void;
  depth?: number;
}) {
  return (
    <fieldset>
      <legend>Package contents {depth + 1}</legend>
      <AmountFields
        label="Contents amount"
        amount={amount}
        allowSum={false}
        onChange={(next) => onChange({ ...next, package: amount.package })}
      />
      {depth < 6 && (
        <label>
          <input
            type="checkbox"
            checked={!!amount.package}
            onChange={(e) =>
              onChange({
                ...amount,
                package: e.target.checked
                  ? {
                      ...unspecified(),
                      kind: "measured",
                      value: "1",
                      unit: "g",
                    }
                  : null,
              })
            }
          />{" "}
          Nested package
        </label>
      )}
      {amount.package && (
        <PackageFields
          amount={amount.package}
          depth={depth + 1}
          onChange={(next) => onChange({ ...amount, package: next })}
        />
      )}
    </fieldset>
  );
}

function EvidenceFields({
  label,
  evidence,
  onChange,
  isYield = false,
}: {
  label: string;
  evidence: MeasurementEvidence;
  onChange: (value: MeasurementEvidence) => void;
  isYield?: boolean;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <AmountFields
        label="Evidence amount"
        amount={evidence.amount}
        allowSum={false}
        onChange={(amount) => onChange({ ...evidence, amount })}
      />
      <label>
        Evidence state
        <input
          value={evidence.state ?? ""}
          required={isYield}
          onChange={(e) => onChange({ ...evidence, state: e.target.value })}
        />
      </label>
      {!isYield && (
        <label>
          Evidence basis
          <select
            value={evidence.basis ?? "consumption"}
            onChange={(e) =>
              onChange({
                ...evidence,
                basis: e.target.value as MeasurementEvidence["basis"],
              })
            }
          >
            <option value="purchase">Purchase</option>
            <option value="consumption">Consumption</option>
            <option value="usable">Usable</option>
          </select>
        </label>
      )}
      <label>
        Evidence source
        <input
          required
          value={evidence.source ?? "author"}
          onChange={(e) => onChange({ ...evidence, source: e.target.value })}
        />
      </label>
      <label>
        Certainty
        <select
          value={evidence.certainty ?? "exact"}
          onChange={(e) =>
            onChange({
              ...evidence,
              certainty: e.target.value as MeasurementEvidence["certainty"],
            })
          }
        >
          <option value="exact">Exact</option>
          <option value="estimated">Estimated</option>
        </select>
      </label>
      <label>
        Source family
        <input
          value={evidence.source_family ?? ""}
          onChange={(e) =>
            onChange({ ...evidence, source_family: e.target.value || null })
          }
        />
      </label>
      <label>
        Evidence context
        <input
          value={evidence.context ?? ""}
          onChange={(e) => onChange({ ...evidence, context: e.target.value })}
        />
      </label>
      <label>
        Evidence convention
        <select
          value={evidence.convention ?? ""}
          onChange={(e) =>
            onChange({
              ...evidence,
              convention: (e.target.value ||
                null) as MeasurementEvidence["convention"],
            })
          }
        >
          <option value="">Recipe convention</option>
          <option value="us_customary">US customary</option>
          <option value="metric">Metric</option>
          <option value="uk">UK imperial</option>
        </select>
      </label>
    </fieldset>
  );
}

function ChoicePicker({
  initial,
  amount,
  onSelect,
}: {
  initial: string;
  amount: Amount;
  onSelect: (food: Food, factor?: string, unit?: string) => void;
}) {
  const [pending, setPending] = useState<Food | null>(null);
  const [error, setError] = useState("");
  return (
    <>
      <FoodPicker
        initial={initial}
        onSelect={(food) => {
          setError("");
          if (food.relationship?.kind === "substitute") setPending(food);
          else {
            setPending(null);
            onSelect(food);
          }
        }}
      />
      {pending && (
        <fieldset>
          <legend>Confirm substitution</legend>
          <p>
            Use {pending.name} with quantity factor{" "}
            {pending.relationship?.quantity_factor}. The original wording
            remains available.
          </p>
          {(!amount.unit ||
            amount.unit.toLowerCase() !==
              pending.relationship?.requested_unit) && (
            <p role="status">
              The requested unit must match{" "}
              {pending.relationship?.requested_unit}.
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            disabled={
              amount.kind !== "measured" ||
              !!amount.sum ||
              amount.unit?.toLowerCase() !==
                pending.relationship?.requested_unit
            }
            onClick={() => {
              const factor = pending.relationship?.quantity_factor;
              const unit = pending.relationship?.substitute_unit;
              if (!factor || !unit) return;
              try {
                multiplyAmount(amount, factor);
              } catch {
                setError(
                  "Enter a positive number or fraction, or an ordered range, before applying a substitution.",
                );
                return;
              }
              onSelect(pending, factor, unit);
              setPending(null);
            }}
          >
            Apply substitution
          </button>
          <button type="button" onClick={() => setPending(null)}>
            Cancel substitution
          </button>
        </fieldset>
      )}
    </>
  );
}

const blankChoice = (): Choice => ({
  food: "",
  amount: unspecified(),
  package: null,
  size: null,
  preparation: [],
  form_constraint: null,
  purpose: null,
  notes: null,
});

export function AmountFields({
  label,
  amount,
  onChange,
  allowSum = true,
}: {
  label: string;
  amount: Amount;
  onChange: (amount: Amount) => void;
  allowSum?: boolean;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <label>
        Kind
        <select
          value={amount.kind}
          onChange={(e) => {
            const kind = e.target.value as Amount["kind"];
            onChange({
              ...unspecified(),
              kind,
              value: kind === "measured" ? "1" : null,
            });
          }}
        >
          <option value="measured">Measured</option>
          <option value="unspecified">Unspecified</option>
          <option value="to_taste">To taste</option>
          <option value="as_needed">As needed</option>
        </select>
      </label>
      {amount.kind === "measured" && allowSum && (
        <label>
          <input
            type="checkbox"
            checked={!!amount.sum}
            onChange={(e) => {
              onChange(
                e.target.checked
                  ? {
                      ...unspecified(),
                      kind: "measured",
                      sum: [
                        {
                          ...unspecified(),
                          kind: "measured",
                          value: "1",
                          unit: amount.unit,
                        },
                        {
                          ...unspecified(),
                          kind: "measured",
                          value: "1",
                          unit: amount.unit,
                        },
                      ],
                    }
                  : { ...unspecified(), kind: "measured", value: "1" },
              );
            }}
          />{" "}
          Sum of amounts
        </label>
      )}
      {amount.sum && (
        <>
          <label>
            <input
              type="checkbox"
              checked={amount.approximate}
              onChange={(e) =>
                onChange({ ...amount, approximate: e.target.checked })
              }
            />{" "}
            Approximate total
          </label>
          {amount.sum.map((term, index) => (
            <div key={index}>
              <AmountFields
                label={"Term " + (index + 1)}
                amount={term}
                allowSum={false}
                onChange={(next) =>
                  onChange({
                    ...amount,
                    sum: amount.sum!.map((t, i) => (i === index ? next : t)),
                  })
                }
              />
              {amount.sum!.length > 2 && (
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      ...amount,
                      sum: amount.sum!.filter((_, i) => i !== index),
                    })
                  }
                >
                  Remove term
                </button>
              )}
            </div>
          ))}
          {amount.sum.length < 20 && (
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...amount,
                  sum: [
                    ...amount.sum!,
                    { ...unspecified(), kind: "measured", value: "1" },
                  ],
                })
              }
            >
              Add term
            </button>
          )}
        </>
      )}
      {amount.kind === "measured" && !amount.sum && (
        <>
          <label>
            <input
              type="checkbox"
              checked={amount.min !== null}
              onChange={(e) =>
                onChange({
                  ...amount,
                  value: e.target.checked ? null : "1",
                  min: e.target.checked ? "1" : null,
                  max: e.target.checked ? "2" : null,
                })
              }
            />{" "}
            Range
          </label>
          {(amount.min !== null
            ? (["min", "max"] as const)
            : (["value"] as const)
          ).map((k) => (
            <label key={k}>
              {k}
              <input
                value={amount[k] ?? ""}
                onChange={(e) => onChange({ ...amount, [k]: e.target.value })}
              />
            </label>
          ))}
          <label>
            Unit
            <input
              value={amount.unit ?? ""}
              onChange={(e) =>
                onChange({
                  ...amount,
                  unit: e.target.value || null,
                  source_unit: null,
                })
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={amount.approximate}
              onChange={(e) =>
                onChange({ ...amount, approximate: e.target.checked })
              }
            />{" "}
            Approximate
          </label>
        </>
      )}
    </fieldset>
  );
}

function clearFoodEvidence(choice: Choice): Choice {
  return {
    ...choice,
    package: null,
    per_item: null,
    equivalents: [],
    yield: null,
    additional: [],
    state: "",
    size: null,
    preparation: [],
    form_constraint: null,
    unit_kind: null,
  };
}

/** The draft lists hold what is typed, so spaces and blank entries go only when applied. */
function withoutBlanks(draft: Interpretation): Interpretation {
  const clean = (list: string[]) =>
    list.map((entry) => entry.trim()).filter(Boolean);
  return {
    ...draft,
    unresolved: clean(draft.unresolved),
    requirements: draft.requirements.map((r) => ({
      ...r,
      choices: r.choices.map((choice) => ({
        ...choice,
        preparation: clean(choice.preparation),
      })),
    })),
  };
}

export function IngredientReview({
  line,
  onApply,
}: {
  line: Line;
  onApply: (value: Interpretation) => void;
}) {
  const { read, run, busy: loading, error } = usePanelRequest();
  const [draft, setDraft] = useState<Interpretation | null>(null);
  const [factorNotice, setFactorNotice] = useState(false);
  const preview = () =>
    run(async () =>
      setDraft(
        line.interpretation ??
          (await read<Interpretation>("/ingredients/interpret", {
            text: line.text,
          })),
      ),
    );
  function changeRequirement(index: number, updated: Requirement) {
    if (draft)
      setDraft({
        ...draft,
        requirements: draft.requirements.map((r, i) =>
          i === index ? updated : r,
        ),
      });
  }
  return (
    <section
      aria-label={"Interpretation of " + line.text}
      data-ingredient-review-open={draft || loading ? "true" : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement)
          e.preventDefault();
      }}
    >
      {!draft &&
        line.interpretation &&
        (line.interpretation.needs_review ||
          (line.interpretation.source_text &&
            line.interpretation.source_text !== line.text)) && (
          <p role="status">
            Interpretation needs review after wording changed.
          </p>
        )}
      {!draft && !!line.interpretation?.unresolved.length && (
        <p role="status">
          Partial interpretation · unresolved evidence remains.
        </p>
      )}
      {!draft && (
        <button type="button" disabled={loading} onClick={() => void preview()}>
          Review interpretation
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {draft && (
        <>
          <p>Original wording: {line.text}</p>
          {factorNotice && (
            <p role="status">
              Food or amount changed. Review package sizes, equivalents, yields
              and preparation.
            </p>
          )}
          {draft.source_text && draft.source_text !== line.text && (
            <p role="status">
              Original wording changed. Check this interpretation before
              applying.
            </p>
          )}
          <label>
            Unresolved evidence (one item per line)
            <textarea
              value={draft.unresolved.join("\n")}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  unresolved: e.target.value.split("\n"),
                })
              }
            />
          </label>
          {draft.requirements.map((r, ri) => (
            <fieldset key={ri}>
              <legend>Requirement {ri + 1}</legend>
              <label>
                <input
                  type="checkbox"
                  checked={r.optional}
                  onChange={(e) =>
                    changeRequirement(ri, { ...r, optional: e.target.checked })
                  }
                />{" "}
                Optional
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={r.divided}
                  onChange={(e) =>
                    changeRequirement(ri, { ...r, divided: e.target.checked })
                  }
                />{" "}
                Divided total
              </label>
              {r.choices.map((choice, ci) => {
                const change = (updated: Choice) =>
                  changeRequirement(ri, {
                    ...r,
                    choices: r.choices.map((c, i) => (i === ci ? updated : c)),
                  });
                const amount = choice.amount;
                const requestedFood =
                  choice.substitution?.requested_food ??
                  choice.satisfaction?.requested_food ??
                  choice.food;
                const requestedForm =
                  choice.substitution?.requested_form ??
                  choice.satisfaction?.requested_form;
                const requestedLabel =
                  requestedFood +
                  (requestedForm ? " (" + requestedForm + ")" : "");
                const requestedAmount =
                  choice.substitution?.requested_amount ?? amount;
                return (
                  <fieldset key={ci}>
                    <legend>Choice {ci + 1}</legend>
                    <label>
                      Food
                      <input
                        required
                        disabled={!!choice.substitution}
                        value={choice.food}
                        onChange={(e) => {
                          setFactorNotice(true);
                          change({
                            ...clearFoodEvidence(choice),
                            food: e.target.value,
                            food_id: null,
                            substitution: null,
                            satisfaction: null,
                            selection_evidence: null,
                          });
                        }}
                      />
                    </label>
                    {choice.food_id && (
                      <p role="status">Catalog identity selected.</p>
                    )}
                    {choice.substitution && (
                      <p role="status">
                        Substitution for {requestedLabel} ·{" "}
                        {amountLabel(requestedAmount)} → {amountLabel(amount)} ·
                        factor {choice.substitution.quantity_factor}.
                        <button
                          type="button"
                          onClick={() => {
                            setFactorNotice(true);
                            change({
                              ...clearFoodEvidence(choice),
                              food: requestedFood,
                              food_id: null,
                              amount: requestedAmount,
                              form_constraint:
                                requestedForm ?? choice.form_constraint,
                              substitution: null,
                              selection_evidence: null,
                            });
                          }}
                        >
                          Restore requested food and amount
                        </button>
                      </p>
                    )}
                    {choice.satisfaction && (
                      <p role="status">
                        Satisfies {requestedLabel}.
                        <button
                          type="button"
                          onClick={() => {
                            setFactorNotice(true);
                            change({
                              ...clearFoodEvidence(choice),
                              food: requestedFood,
                              food_id: null,
                              form_constraint:
                                requestedForm ?? choice.form_constraint,
                              satisfaction: null,
                              selection_evidence: null,
                            });
                          }}
                        >
                          Restore requested food
                        </button>
                      </p>
                    )}
                    <details>
                      <summary>Resolve with catalog</summary>
                      <ChoicePicker
                        key={requestedFood}
                        initial={requestedFood}
                        amount={requestedAmount}
                        onSelect={(food, factor, unit) => {
                          const target =
                            food.relationship?.target_name ?? requestedFood;
                          const sameName =
                            choice.food.trim().toLocaleLowerCase() ===
                            food.name.trim().toLocaleLowerCase();
                          const compatibleForm =
                            !food.form ||
                            !choice.form_constraint ||
                            food.form.toLocaleLowerCase() ===
                              choice.form_constraint.toLocaleLowerCase();
                          const changed = choice.food_id
                            ? choice.food_id !== food.id
                            : !(sameName && compatibleForm);
                          if (changed) setFactorNotice(true);
                          change({
                            ...(changed ? clearFoodEvidence(choice) : choice),
                            food: food.name,
                            food_id: food.id,
                            form_constraint: changed
                              ? food.form || null
                              : choice.form_constraint || food.form || null,
                            selection_evidence: food.selection_evidence ?? null,
                            amount: factor
                              ? {
                                  ...multiplyAmount(requestedAmount, factor),
                                  unit: unit ?? requestedAmount.unit,
                                  source_unit: null,
                                }
                              : requestedAmount,
                            substitution:
                              factor && food.relationship
                                ? {
                                    relation_id: food.relationship.id,
                                    requested_food: target,
                                    requested_form:
                                      food.relationship.target_form || null,
                                    requested_amount: requestedAmount,
                                    quantity_factor: factor,
                                  }
                                : null,
                            satisfaction:
                              food.relationship?.kind === "satisfies"
                                ? {
                                    relation_id: food.relationship.id,
                                    requested_food: target,
                                    requested_form:
                                      food.relationship.target_form || null,
                                  }
                                : null,
                          });
                        }}
                      />
                    </details>
                    {!choice.substitution && (
                      <AmountFields
                        label="Amount"
                        amount={amount}
                        onChange={(next) => {
                          const unitChanged =
                            next.unit !== amount.unit ||
                            !!next.sum !== !!amount.sum;
                          if (
                            choice.equivalents?.length ||
                            choice.yield ||
                            (unitChanged && (choice.package || choice.per_item))
                          )
                            setFactorNotice(true);
                          change({
                            ...choice,
                            amount: next,
                            equivalents: [],
                            yield: null,
                            ...(unitChanged
                              ? {
                                  package: null,
                                  per_item: null,
                                  unit_kind: null,
                                }
                              : {}),
                          });
                        }}
                      />
                    )}
                    <label>
                      Size
                      <input
                        value={choice.size ?? ""}
                        onChange={(e) =>
                          change({ ...choice, size: e.target.value || null })
                        }
                      />
                    </label>
                    <label>
                      Preparation, comma separated
                      <input
                        value={choice.preparation.join(",")}
                        onChange={(e) =>
                          change({
                            ...choice,
                            preparation: e.target.value.split(","),
                          })
                        }
                      />
                    </label>
                    <label>
                      Form constraint
                      <input
                        value={choice.form_constraint ?? ""}
                        onChange={(e) =>
                          change({
                            ...choice,
                            form_constraint: e.target.value || null,
                          })
                        }
                      />
                    </label>
                    <label>
                      Purpose
                      <input
                        value={choice.purpose ?? ""}
                        onChange={(e) =>
                          change({ ...choice, purpose: e.target.value || null })
                        }
                      />
                    </label>
                    <label>
                      Notes
                      <input
                        value={choice.notes ?? ""}
                        onChange={(e) =>
                          change({ ...choice, notes: e.target.value || null })
                        }
                      />
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={choice.package !== null}
                        onChange={(e) =>
                          change({
                            ...choice,
                            package: e.target.checked
                              ? {
                                  ...unspecified(),
                                  kind: "measured",
                                  value: "1",
                                }
                              : null,
                          })
                        }
                      />{" "}
                      Has package
                    </label>
                    {choice.package && (
                      <PackageFields
                        amount={choice.package}
                        onChange={(next) =>
                          change({ ...choice, package: next })
                        }
                      />
                    )}
                    <label>
                      <input
                        type="checkbox"
                        checked={!!choice.per_item}
                        onChange={(e) =>
                          change({
                            ...choice,
                            per_item: e.target.checked
                              ? {
                                  ...unspecified(),
                                  kind: "measured",
                                  value: "1",
                                  unit: "g",
                                }
                              : null,
                            package: e.target.checked ? null : choice.package,
                          })
                        }
                      />{" "}
                      Per-item amount
                    </label>
                    {choice.per_item && (
                      <AmountFields
                        label="Per item"
                        amount={choice.per_item}
                        allowSum={false}
                        onChange={(next) =>
                          change({ ...choice, per_item: next })
                        }
                      />
                    )}
                    <label>
                      Custom unit meaning
                      <select
                        value={choice.unit_kind ?? ""}
                        onChange={(e) =>
                          change({
                            ...choice,
                            unit_kind: (e.target.value ||
                              null) as Choice["unit_kind"],
                          })
                        }
                      >
                        <option value="">Unspecified</option>
                        <option value="item">Individual item</option>
                        <option value="package">Package</option>
                      </select>
                    </label>
                    <label>
                      Food state
                      <input
                        value={choice.state ?? ""}
                        onChange={(e) =>
                          change({ ...choice, state: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Measurement basis
                      <select
                        value={choice.basis ?? "consumption"}
                        onChange={(e) =>
                          change({
                            ...choice,
                            basis: e.target.value as Choice["basis"],
                          })
                        }
                      >
                        <option value="purchase">Purchase</option>
                        <option value="consumption">Consumption</option>
                        <option value="usable">Usable</option>
                      </select>
                    </label>
                    {(choice.additional ?? []).map((extra, index) => (
                      <div key={index}>
                        <AmountFields
                          label={"Additional amount " + (index + 1)}
                          amount={extra}
                          onChange={(next) =>
                            change({
                              ...choice,
                              additional: choice.additional!.map((v, i) =>
                                i === index
                                  ? { ...next, purpose: v.purpose }
                                  : v,
                              ),
                            })
                          }
                        />
                        <label>
                          Additional purpose
                          <input
                            required
                            value={extra.purpose}
                            onChange={(e) =>
                              change({
                                ...choice,
                                additional: choice.additional!.map((v, i) =>
                                  i === index
                                    ? { ...v, purpose: e.target.value }
                                    : v,
                                ),
                              })
                            }
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            change({
                              ...choice,
                              additional: choice.additional!.filter(
                                (_, i) => i !== index,
                              ),
                            })
                          }
                        >
                          Remove additional amount
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        change({
                          ...choice,
                          additional: [
                            ...(choice.additional ?? []),
                            {
                              ...unspecified(),
                              kind: "as_needed",
                              purpose: "greasing",
                            },
                          ],
                        })
                      }
                    >
                      Add additional amount
                    </button>
                    {(choice.equivalents ?? []).map((eq, index) => (
                      <div key={index}>
                        <EvidenceFields
                          label={"Equivalent " + (index + 1)}
                          evidence={eq}
                          onChange={(next) =>
                            change({
                              ...choice,
                              equivalents: choice.equivalents!.map((v, i) =>
                                i === index ? next : v,
                              ),
                            })
                          }
                        />
                        <button
                          type="button"
                          onClick={() =>
                            change({
                              ...choice,
                              equivalents: choice.equivalents!.filter(
                                (_, i) => i !== index,
                              ),
                            })
                          }
                        >
                          Remove equivalent
                        </button>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        change({
                          ...choice,
                          equivalents: [
                            ...(choice.equivalents ?? []),
                            {
                              amount: {
                                ...unspecified(),
                                kind: "measured",
                                value: "1",
                                unit: "g",
                              },
                              source: "author",
                              certainty: "exact",
                            },
                          ],
                        })
                      }
                    >
                      Add equivalent
                    </button>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!choice.yield}
                        onChange={(e) =>
                          change({
                            ...choice,
                            yield: e.target.checked
                              ? {
                                  amount: {
                                    ...unspecified(),
                                    kind: "measured",
                                    value: "1",
                                    unit: "g",
                                  },
                                  state: "drained",
                                  basis: "usable",
                                  source: "author",
                                  certainty: "exact",
                                }
                              : null,
                          })
                        }
                      />{" "}
                      Usable yield
                    </label>
                    {choice.yield && (
                      <EvidenceFields
                        label="Usable yield"
                        evidence={choice.yield}
                        isYield
                        onChange={(next) => change({ ...choice, yield: next })}
                      />
                    )}
                    <button
                      type="button"
                      disabled={r.choices.length === 1}
                      onClick={() =>
                        changeRequirement(ri, {
                          ...r,
                          choices: r.choices.filter((_, i) => i !== ci),
                        })
                      }
                    >
                      Remove choice
                    </button>
                  </fieldset>
                );
              })}
              <button
                type="button"
                onClick={() =>
                  changeRequirement(ri, {
                    ...r,
                    choices: [...r.choices, blankChoice()],
                  })
                }
              >
                Add alternative
              </button>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    requirements: draft.requirements.filter((_, i) => i !== ri),
                  })
                }
              >
                Remove requirement
              </button>
            </fieldset>
          ))}
          <button
            type="button"
            onClick={() =>
              setDraft({
                ...draft,
                requirements: [
                  ...draft.requirements,
                  { choices: [blankChoice()], optional: false, divided: false },
                ],
                unresolved: draft.unresolved,
              })
            }
          >
            Add requirement
          </button>
          <button
            type="button"
            onClick={() => {
              // From here on it is the cook's, also when they changed nothing.
              const { automatic: _mark, ...reviewed } = withoutBlanks(draft);
              onApply({
                ...reviewed,
                source_text: line.text,
                needs_review: false,
              });
              setDraft(null);
            }}
          >
            Apply interpretation
          </button>
          <button type="button" onClick={() => setDraft(null)}>
            Cancel review
          </button>
        </>
      )}
    </section>
  );
}
