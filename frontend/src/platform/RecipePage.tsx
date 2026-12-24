import { useLayoutEffect, useState } from "react";
import type { Document, Line, Recipe } from "./api";
import { ComponentSummary } from "./ComponentLinks";
import { CookPlanPanel } from "./CookPlanPanel";
import { EngineeringSummary } from "./EngineeringEditor";
import { FoodResolutionPanel } from "./FoodResolutionPanel";
import { ImageOrigin } from "./ImageReview";
import type { InterchangeFormat } from "./InterchangePanel";
import { MeasurementPanel } from "./MeasurementPanel";
import { useMode } from "./mode";
import { inputNote, linkNote, planNotes, yieldNote } from "./planNotes";
import { QuickQuantity } from "./QuickQuantity";
import { RecipeFormat, type CookPlanView } from "./RecipeFormat";
import { RefreshPanel } from "./RefreshPanel";
import { SpanReviewPanel } from "./SpanReviewPanel";
import { OpeningContext, useOpening } from "./steadyPage";

export type EditRequest = {
  draft?: Document;
  reason?: string;
  /** Ingredient position to focus. */ focus?: number;
};

type Props = {
  recipe: Recipe;
  /** Kitchen view hides everything but reading. The panels stay mounted. */
  kitchen: boolean;
  /** The plan the cook panel last showed for this revision. */
  plan: CookPlanView | null;
  onPlan: (plan: CookPlanView | null) => void;
  /** Opens the cook session that was just started. */
  onCook: (id: string) => void;
  onChange: (recipe: Recipe) => void;
  onReload: () => void;
  onOpen: (recipeId: string) => void;
  onEdit: (request?: EditRequest) => void;
  onConvert: () => void;
  onHistory: () => void;
  onInterchange: (mode: "edit" | "export", format: InterchangeFormat) => void;
  onImport: (importId: string | null) => void;
  onImage: (imageId: string | null) => void;
  onLibrary: () => void;
};

/** The recipe reads at once. Its controls follow when nothing above them can still move them. */
export function RecipePage(props: Props) {
  const { opening, begin } = useOpening();
  const { waiting } = useMode();
  // Its tools stand among the other controls, so those wait for the mode too.
  useLayoutEffect(() => {
    if (waiting) return begin();
  }, [waiting, begin]);
  return (
    <OpeningContext.Provider value={begin}>
      <Page {...props} opening={opening} />
    </OpeningContext.Provider>
  );
}

function Page({
  opening,
  recipe,
  kitchen,
  plan,
  onPlan,
  onCook,
  onChange,
  onReload,
  onOpen,
  onEdit,
  onConvert,
  onHistory,
  onInterchange,
  onImport,
  onImage,
  onLibrary,
}: Props & { opening: boolean }) {
  const { dev } = useMode();
  const [planShown, setPlanShown] = useState<CookPlanView | null>(null);
  const applied =
    planShown?.revision_id === recipe.revision_id ? planShown : null;
  const notes = applied && planNotes(recipe, applied);
  const beside = (note: string | null) =>
    note && <span className="plan-note">{"Plan: " + note}</span>;
  return (
    <article className={opening ? "controls-later" : undefined}>
      <h2>{recipe.document.title}</h2>
      <p>Revision {recipe.number}</p>
      {opening && (
        <p role="status">
          Loading your saved view, cooking plan and linked recipes. The buttons
          appear when they are in.
        </p>
      )}
      <RecipeFormat
        opening={opening}
        recipe={recipe}
        onRecipeRefresh={onReload}
        kitchen={kitchen}
        plan={plan}
        onPlanShown={setPlanShown}
        onRepair={recipe.archived ? undefined : () => onEdit()}
      >
        {(planNote) => (
          <>
            <h3>Ingredients</h3>
            {(() => {
              const groups = recipe.document.ingredient_groups ?? [];
              const groupMap = new Map(groups.map((g) => [g.id, g.title]));
              const renderItem = (l: Line) => (
                <li key={l.id}>
                  {l.text}
                  {l.id && planNote(l.id)}
                  {l.id &&
                    !l.unresolved &&
                    !l.interpretation?.needs_review &&
                    (!l.interpretation?.source_text ||
                      l.interpretation.source_text === l.text) &&
                    !!l.interpretation?.requirements.length && (
                      <QuickQuantity
                        key={recipe.revision_id + ":" + l.id}
                        line={l}
                        index={recipe.document.ingredients.findIndex(
                          (item) => item.id === l.id,
                        )}
                        recipe={recipe}
                        onRefresh={onReload}
                      />
                    )}
                  {(l.interpretation?.needs_review ||
                    (l.interpretation?.source_text &&
                      l.interpretation.source_text !== l.text)) && (
                    <span className="unresolved-tag">
                      {" "}
                      (interpretation needs review)
                    </span>
                  )}
                  {!!l.interpretation?.unresolved.length && (
                    <span className="unresolved-tag">
                      {" "}
                      (partial interpretation)
                    </span>
                  )}
                  {(l.unresolved ||
                    l.interpretation?.needs_review ||
                    !!l.interpretation?.unresolved.length ||
                    (l.interpretation?.source_text &&
                      l.interpretation.source_text !== l.text)) && (
                    <button
                      type="button"
                      hidden={kitchen}
                      disabled={!!recipe.archived}
                      onClick={() => {
                        onEdit({
                          focus: recipe.document.ingredients.findIndex(
                            (item) => item.id === l.id,
                          ),
                        });
                      }}
                    >
                      Review ingredient
                    </button>
                  )}
                  {l.unresolved && (
                    <span className="unresolved-tag">
                      {" "}
                      (unresolved — excluded from calculations)
                    </span>
                  )}
                  {l.id && (
                    <FoodResolutionPanel
                      key={
                        "food:" +
                        recipe.id +
                        ":" +
                        recipe.revision_id +
                        ":" +
                        l.id
                      }
                      recipe={recipe}
                      line={l}
                      hideActions={kitchen}
                      onChange={onChange}
                      onEdit={() =>
                        onEdit({
                          focus: recipe.document.ingredients.findIndex(
                            (item) => item.id === l.id,
                          ),
                        })
                      }
                    />
                  )}
                  {l.id && (
                    <SpanReviewPanel
                      key={
                        "spans:" +
                        recipe.id +
                        ":" +
                        recipe.revision_id +
                        ":" +
                        l.id
                      }
                      recipe={recipe}
                      line={l}
                      hideActions={kitchen}
                      onChange={onChange}
                      onEdit={() =>
                        onEdit({
                          focus: recipe.document.ingredients.findIndex(
                            (item) => item.id === l.id,
                          ),
                        })
                      }
                    />
                  )}
                </li>
              );
              if (groups.length === 0) {
                return <ul>{recipe.document.ingredients.map(renderItem)}</ul>;
              }
              const ungrouped = recipe.document.ingredients.filter(
                (l) => !l.group || !groupMap.has(l.group),
              );
              return (
                <>
                  {groups.map((g) => (
                    <div key={g.id}>
                      <h4>{g.title}</h4>
                      <ul>
                        {recipe.document.ingredients
                          .filter((l) => l.group === g.id)
                          .map(renderItem)}
                      </ul>
                    </div>
                  ))}
                  {ungrouped.length > 0 && <ul>{ungrouped.map(renderItem)}</ul>}
                </>
              );
            })()}
            <h3>Steps</h3>
            {!recipe.document.steps.length && (
              <p role="status">Incomplete recipe · Steps are missing.</p>
            )}
            {(() => {
              const groups = recipe.document.instruction_groups ?? [];
              const groupMap = new Map(groups.map((g) => [g.id, g.title]));
              const renderStep = (l: Line) => (
                <li key={l.id}>
                  {l.text}
                  {l.optional && (
                    <span className="optional-tag"> (optional)</span>
                  )}
                </li>
              );
              if (groups.length === 0) {
                return <ol>{recipe.document.steps.map(renderStep)}</ol>;
              }
              const ungrouped = recipe.document.steps.filter(
                (l) => !l.group || !groupMap.has(l.group),
              );
              return (
                <>
                  {groups.map((g) => (
                    <div key={g.id}>
                      <h4>{g.title}</h4>
                      <ol>
                        {recipe.document.steps
                          .filter((l) => l.group === g.id)
                          .map(renderStep)}
                      </ol>
                    </div>
                  ))}
                  {ungrouped.length > 0 && <ol>{ungrouped.map(renderStep)}</ol>}
                </>
              );
            })()}
          </>
        )}
      </RecipeFormat>
      <EngineeringSummary
        document={recipe.document}
        planNote={(action, position) =>
          notes &&
          beside(inputNote(recipe.document, applied, notes, action, position))
        }
      />
      <div className="linked-recipes">
        <ComponentSummary
          key={"links:" + recipe.id + ":" + recipe.revision_id}
          document={recipe.document}
          planNote={(use) => applied && beside(linkNote(use, applied))}
          yieldNote={(output) => applied && beside(yieldNote(output, applied))}
          onOpen={onOpen}
        />
      </div>
      <div hidden={kitchen}>
        <CookPlanPanel
          key={"plan:" + recipe.id + ":" + recipe.revision_id}
          recipe={recipe}
          onPlan={onPlan}
          onCook={onCook}
          onPropose={(draft, reason) => onEdit({ draft, reason })}
        />
        <MeasurementPanel
          key={"measure:" + recipe.id + ":" + recipe.revision_id}
          recipe={recipe}
          onRefresh={onReload}
        />
        {recipe.source_import_id && !recipe.archived && (
          <RefreshPanel
            key={"refresh:" + recipe.id}
            recipe={recipe}
            onChange={onChange}
          />
        )}
        {recipe.source_import_id && (
          <button onClick={() => onImport(recipe.source_import_id ?? null)}>
            View import evidence
          </button>
        )}
        {recipe.source_image_id && (
          <ImageOrigin
            key={recipe.source_image_id}
            id={recipe.source_image_id}
            onOpen={() => onImage(recipe.source_image_id ?? null)}
          />
        )}
        {dev && (
          <button disabled={!!recipe.archived} onClick={onConvert}>
            Convert to engineering
          </button>
        )}
        <button onClick={onHistory}>History and lifecycle</button>
        <button disabled={!!recipe.archived} onClick={() => onEdit()}>
          <span aria-hidden="true">✎ </span>Edit recipe
        </button>
        {dev && (
          <details className="secondary-actions">
            <summary>⋯ More recipe actions</summary>
            <button
              disabled={!!recipe.archived}
              onClick={() => onInterchange("edit", "yaml")}
            >
              Edit YAML / JSON
            </button>
            <button onClick={() => onInterchange("export", "yaml")}>
              Export YAML
            </button>
            <button onClick={() => onInterchange("export", "json")}>
              Export JSON
            </button>
          </details>
        )}
        <button onClick={onLibrary}>Library</button>
      </div>
    </article>
  );
}
