import type { ScalingRule } from "../types";
import { Field, Input, Select } from "../components";

export function ScalingEditor({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  error?: string;
  value?: ScalingRule | null;
  onChange: (value: ScalingRule | null) => void;
}) {
  const mode = value?.mode ?? "linear";
  return (
    <fieldset>
      <legend>{label}</legend>
      <Field label="Scaling method" error={error}>
        <Select
          aria-label={label}
          value={mode}
          onChange={(event) => {
            const next = event.target.value as ScalingRule["mode"];
            onChange(
              next === "linear"
                ? null
                : {
                    mode: next,
                    ...(next === "adjusted" ? { exponent: 0.5 } : {}),
                    ...(next === "batch" ? { capacity: 1 } : {}),
                  },
            );
          }}
        >
          <option value="linear">Proportional</option>
          <option value="fixed">Fixed</option>
          <option value="adjusted">Adjusted</option>
          <option value="batch">By batch</option>
        </Select>
      </Field>
      {mode === "adjusted" && (
        <Field label="Adjustment exponent (0–2)">
          <Input
            aria-label={label + " exponent"}
            type="number"
            min="0"
            max="2"
            step="any"
            value={value?.exponent ?? 0.5}
            onChange={(event) =>
              onChange({ mode, exponent: Number(event.target.value) })
            }
          />
        </Field>
      )}
      {mode === "batch" && (
        <Field label="Capacity in original batches">
          <Input
            aria-label={label + " capacity"}
            type="number"
            min="0.01"
            step="any"
            value={value?.capacity ?? 1}
            onChange={(event) =>
              onChange({ mode, capacity: Number(event.target.value) })
            }
          />
        </Field>
      )}
    </fieldset>
  );
}
