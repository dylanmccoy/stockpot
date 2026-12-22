import type { ActionDraft } from "./RecipeActionEditor";
import type { RecipeFormState } from "./RecipeForm";

export type DiagramSource = {
  kind: "ingredient" | "result";
  uid: string;
  fromStep?: string;
};

type DependencyStep = {
  uid: string;
  text: string;
  action?: Pick<
    ActionDraft,
    "inputStepUids" | "prerequisiteUids" | "outputName"
  > | null;
};

// Both the table and the selectors use this check for new step dependencies.
export function canAddDependency(
  steps: DependencyStep[],
  source: string,
  target: string,
): boolean {
  const sourceIndex = steps.findIndex((s) => s.uid === source);
  const targetIndex = steps.findIndex((s) => s.uid === target);
  if (
    sourceIndex < 0 ||
    targetIndex <= sourceIndex ||
    !steps[sourceIndex].text.trim()
  )
    return false;
  const pending = [source];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === target) return false;
    if (seen.has(id)) continue;
    seen.add(id);
    const action = steps.find((s) => s.uid === id)?.action;
    if (action)
      pending.push(...action.inputStepUids, ...action.prerequisiteUids);
  }
  return true;
}

export function canConnect(
  state: RecipeFormState,
  source: DiagramSource,
  target: string,
): boolean {
  const action = state.steps.find((step) => step.uid === target)?.action;
  if (!action || source.fromStep === target) return false;
  const links =
    source.kind === "ingredient" ? action.ingredientUids : action.inputStepUids;
  if (links.includes(source.uid)) return false;
  if (source.kind === "ingredient") {
    if (
      !state.ingredients.some(
        (row) => row.uid === source.uid && row.item.trim(),
      )
    )
      return false;
  } else {
    const step = state.steps.find((s) => s.uid === source.uid);
    if (
      !step?.action?.outputName.trim() ||
      !canAddDependency(state.steps, source.uid, target)
    )
      return false;
  }
  if (source.fromStep) {
    const old = state.steps.find(
      (step) => step.uid === source.fromStep,
    )?.action;
    if (
      !(
        source.kind === "ingredient" ? old?.ingredientUids : old?.inputStepUids
      )?.includes(source.uid)
    )
      return false;
  }
  return true;
}

export function connectDiagram(
  state: RecipeFormState,
  source: DiagramSource,
  target: string,
): RecipeFormState {
  if (!canConnect(state, source, target)) return state;
  const field =
    source.kind === "ingredient" ? "ingredientUids" : "inputStepUids";
  const old = state.steps.find((step) => step.uid === source.fromStep)?.action;
  const allocation = old?.allocations?.find(
    (a) => a.source === source.kind && a.uid === source.uid,
  );
  const matches = (a: { source: string; uid: string }) =>
    a.source === source.kind && a.uid === source.uid;
  return {
    ...state,
    steps: state.steps.map((step) => {
      if (!step.action) return step;
      let action = step.action;
      if (step.uid === source.fromStep) {
        action = {
          ...action,
          [field]: action[field].filter((id) => id !== source.uid),
          mentions: action.mentions?.filter((m) => !matches(m)),
          allocations: action.allocations?.filter((a) => !matches(a)),
          repairNeeds: [
            ...(action.repairNeeds ?? []),
            "Review the instruction after moving its linked input.",
          ],
        };
      }
      if (step.uid === target) {
        action = {
          ...action,
          [field]: [...action[field], source.uid],
          allocations: [
            ...(action.allocations ?? []).filter((a) => !matches(a)),
            ...(allocation ? [allocation] : []),
          ],
          repairNeeds: source.fromStep
            ? [
                ...(action.repairNeeds ?? []),
                "Review this instruction after receiving a moved input.",
              ]
            : action.repairNeeds,
        };
      }
      return action === step.action ? step : { ...step, action };
    }),
  };
}
