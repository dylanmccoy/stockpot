import { AMOUNT } from "../../shopping/lines";
import { exact } from "../exact";
import type { Work } from "./choices";

const MOST = 1000n;
/** Why a number cannot multiply an amount, or nothing. The server refuses it too. */
export function badFactor(typed: string) {
  const text = typed.trim();
  if (!AMOUNT.test(text)) return "Type a number, such as 1.1 or 3/4.";
  const [over, under] = exact(text);
  if (over <= 0n) return "Type a number above 0.";
  if (over > MOST * under) return "Type a number up to 1000.";
  return "";
}

/** Whether a number is still half typed, so that nothing can be worked out or saved. */
export const halfTyped = ({ selections, choices }: Work) =>
  [
    ...Object.values(selections),
    ...choices.flatMap((choice) => Object.values(choice.selections)),
  ].some(
    (s) =>
      (s.substitute && badFactor(s.substitution_factor)) ||
      (s.scale_mode === "custom" && badFactor(s.custom_factor)),
  ) ||
  choices.some(({ stock_amount, extra_amount }) =>
    [stock_amount, extra_amount].some(
      (amount) => !!amount && !AMOUNT.test(amount.trim()),
    ),
  );
