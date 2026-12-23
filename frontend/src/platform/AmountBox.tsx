import { useState, type InputHTMLAttributes } from "react";
import { typedAmount } from "./readableAmount";

/**
 * A text box for an exact amount. It shows a saved fraction as the author's decimal, and what
 * someone types exactly as they type it. The exact value changes only when they edit it.
 */
export function AmountBox({
  value,
  unit,
  onEdit,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value?: string;
  unit?: string;
  onEdit: (value: string) => void;
}) {
  const [typed, setTyped] = useState<string>();
  const exact = value ?? "";
  return (
    <input
      {...props}
      value={typed === exact ? exact : typedAmount(exact, unit)}
      onChange={(e) => {
        setTyped(e.target.value);
        onEdit(e.target.value);
      }}
    />
  );
}
