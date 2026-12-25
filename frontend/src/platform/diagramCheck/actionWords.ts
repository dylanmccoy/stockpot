import type { Document, EngineeringAction, EngineeringInput } from "../api";
import { formatAmount, sumAmounts, unitIn } from "../EngineeringTable";
import { typedAmount } from "../readableAmount";
import { exact, isNone, mixed } from "../recipe/exact";

const minutes = (raw: string | undefined | null, words: string) =>
  isNone(raw) || !/[1-9]/.test(raw)
    ? []
    : [`${mixed(exact(raw))} min ${words}`];

/** What one action takes and makes, how long it takes and what else is known of it, in words. */
export function actionWords(doc: Document, action: EngineeringAction) {
  const graph = doc.engineering!;
  const usesOf = ({ source, source_id }: EngineeringInput) =>
    graph.actions
      .flatMap((each) => each.inputs)
      .filter((i) => i.source === source && i.source_id === source_id).length;
  const takes = action.inputs.map((input) => {
    const alone = usesOf(input) === 1;
    let name: string | undefined;
    let whole: string | undefined;
    if (input.source === "ingredient") {
      const { source_id } = input;
      name = doc.ingredients.find((line) => line.id === source_id)?.text;
      whole = graph.totals.find((t) => t.ingredient_id === source_id)?.quantity;
    } else {
      const maker = graph.actions.find((each) =>
        each.outputs.some((output) => output.id === input.source_id),
      );
      const output = maker?.outputs.find(({ id }) => id === input.source_id);
      const step = doc.steps.findIndex((line) => line.id === maker?.step_id);
      name = output && `${output.label} from step ${step + 1}`;
      whole = output?.quantity;
    }
    if (!name) return "something that is gone";
    const { quantity, fraction, remainder } = input;
    if (remainder) return alone ? name : "the rest of " + name;
    if (!isNone(quantity)) {
      const all =
        alone && !!whole && sumAmounts([quantity]) === sumAmounts([whole]);
      const amount = formatAmount(quantity, unitIn(graph, input) ?? undefined);
      return all ? name : `${amount} of ${name}`;
    }
    if (!isNone(fraction))
      return alone && sumAmounts([fraction]) === "1/1"
        ? name
        : `${typedAmount(fraction)} of ${name}`;
    return alone ? name : name + ", nothing says how much";
  });
  return {
    takes,
    makes: action.outputs.map(({ label, quantity, unit }) =>
      isNone(quantity)
        ? label
        : `${formatAmount(quantity, unit ?? undefined)} of ${label}`,
    ),
    time: [
      ...minutes(action.active_minutes, "hands-on"),
      ...minutes(action.passive_minutes, "waiting"),
    ].join(" and "),
    /** Only someone who works in dev mode writes these. */
    more: [
      action.equipment && "Use: " + action.equipment,
      action.temperature && "Temperature: " + action.temperature,
      action.cue && "Look for: " + action.cue,
      action.optional && "Optional",
    ].filter((each) => typeof each === "string" && !!each) as string[],
  };
}
