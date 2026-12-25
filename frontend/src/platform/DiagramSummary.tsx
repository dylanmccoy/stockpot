import type { Line, Recipe } from "./api";
import { EngineeringSummary } from "./EngineeringEditor";
import type { PlanNote } from "./EngineeringTable";
import { buttonLook } from "./parts/Button";
import { inputNote } from "./planNotes";
import type { CookPlanView } from "./recipe/planView";

/** The actions of a diagram as a list, with what the cook's plan gives each. */
export const DiagramSummary = ({
  recipe: { document },
  dev,
  plan,
  notes,
  stepText,
}: {
  recipe: Recipe;
  dev: boolean;
  plan: CookPlanView | null;
  notes: Map<string, PlanNote[]> | undefined;
  stepText: (step: Line) => string;
}) => (
  <EngineeringSummary
    document={document}
    title={dev ? undefined : "What each step takes"}
    stepText={stepText}
    planNote={(action, position) => {
      const note =
        plan && notes && inputNote(document, plan, notes, action, position);
      return note && <span className="plan-note">{"Plan: " + note}</span>;
    }}
  />
);

/** Why there is no diagram to read, and the way to finish it. */
export const UnfinishedDiagram = ({
  dev,
  onRepair,
}: {
  dev: boolean;
  /** Opens the editor at the diagram. Absent for an archived recipe. */
  onRepair?: () => void;
}) => (
  <p role="status">
    {dev
      ? "Draft graph: traditional prose is shown. "
      : "The diagram of this recipe is not finished, so the recipe shows as text. "}
    {!dev ? (
      "It can be repaired in dev mode, which is in Settings."
    ) : onRepair ? (
      <a
        // Kitchen view has no editor to go to.
        className={buttonLook({ look: "link" }) + " in-data-[kitchen]:hidden"}
        href="#engineering-actions"
        onClick={(e) => {
          e.preventDefault();
          onRepair();
        }}
      >
        Repair the links in the editor
      </a>
    ) : (
      "Unarchive the recipe to repair its links."
    )}
  </p>
);
