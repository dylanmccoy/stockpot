import { useEffect, useRef, useState, type ReactNode } from "react";
import { request, RequestError, type Recipe } from "./api";
import { EngineeringTable, type ScaledInput } from "./EngineeringTable";

type Format = "traditional" | "engineering";
type ViewPreference = {
  version: number;
  format: Format;
  recipe_id?: string;
  recipe_override?: Format | null;
  effective?: Format;
};
type Plan = { scale?: string; engineering_inputs?: ScaledInput[] };
type PendingWrite = { operation_id: string; body: Record<string, unknown> };

const LABEL: Record<Format, string> = {
  traditional: "Traditional",
  engineering: "Engineering",
};
const viewPath = (recipeId: string) =>
  "/preferences/recipe-view?recipe_id=" + encodeURIComponent(recipeId);

/**
 * Chooses the recipe presentation. Saved plans and checks are untouched by switching:
 * this component only reads the cook plan and writes the view preference.
 */
export function RecipeFormat({
  recipe,
  planTick,
  onUnauthorized,
  children,
}: {
  recipe: Recipe;
  planTick: number;
  onUnauthorized: () => void;
  children: ReactNode;
}) {
  const graph = recipe.document.engineering;
  const [view, setView] = useState<ViewPreference | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [message, setMessage] = useState("");
  const [makeDefault, setMakeDefault] = useState(false);
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [busy, setBusy] = useState(false);
  // Keep the latest callback without re-running the loaders on every parent render.
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  // Bumped when the recipe changes; responses from an older generation are dropped.
  const generation = useRef(0);

  useEffect(() => {
    const mine = ++generation.current;
    const live = () => mine === generation.current;
    setView(null);
    setMessage("");
    setPending(null);
    setBusy(false);
    request<ViewPreference>(viewPath(recipe.id)).then(
      (v) => {
        if (live()) setView(v);
      },
      (e: unknown) => {
        if (!live()) return;
        if (e instanceof RequestError && e.status === 401)
          unauthorized.current();
        else setMessage("Could not load the view preference.");
      },
    );
  }, [recipe.id]);

  useEffect(() => {
    if (!graph?.complete) return;
    let live = true;
    request<Plan>(
      "/recipes/" + encodeURIComponent(recipe.id) + "/cook-plan",
    ).then(
      (p) => {
        if (live) setPlan(p);
      },
      (e: unknown) => {
        if (live && e instanceof RequestError && e.status === 401)
          unauthorized.current();
      },
    );
    return () => {
      live = false;
    };
  }, [recipe.id, recipe.revision_id, planTick, graph?.complete]);

  if (!graph) return <>{children}</>;
  if (!graph.complete) {
    return (
      <>
        <p role="status">
          Draft graph: traditional prose is shown.{" "}
          <a href="#engineering-actions">
            Repair the links in Engineering actions
          </a>{" "}
          to use the table.
        </p>
        {children}
      </>
    );
  }
  const effective: Format = view?.effective ?? view?.format ?? "traditional";

  async function save(body: Record<string, unknown>, operation_id: string) {
    const mine = generation.current;
    const live = () => mine === generation.current;
    setBusy(true);
    try {
      const next = await request<ViewPreference>(
        "/preferences/recipe-view",
        "PUT",
        { ...body, operation_id },
      );
      if (!live()) return;
      setView(next);
      setPending(null);
      setMessage("");
    } catch (e) {
      if (!live()) return;
      if (e instanceof RequestError && e.status === 401) unauthorized.current();
      else if (e instanceof RequestError && e.status === 409) {
        setPending(null);
        setMessage("Preferences changed elsewhere. Showing the latest view.");
        setView(null);
        request<ViewPreference>(viewPath(recipe.id)).then(
          (v) => {
            if (live()) setView(v);
          },
          () => {
            if (live()) setMessage("Could not reload the view preference.");
          },
        );
      } else {
        setPending({ operation_id, body });
        setMessage("Save failed. Retry sends the same change.");
      }
    } finally {
      if (live()) setBusy(false);
    }
  }

  function choose(format: Format) {
    if (!view) return;
    const body: Record<string, unknown> = {
      version: view.version,
      recipe_id: recipe.id,
      recipe_format: format,
    };
    if (makeDefault) body.format = format;
    void save(body, crypto.randomUUID());
  }

  function useDefault() {
    if (!view) return;
    void save(
      { version: view.version, recipe_id: recipe.id, recipe_format: null },
      crypto.randomUUID(),
    );
  }

  return (
    <>
      <div role="group" aria-label="Recipe format" className="format-switch">
        {(["traditional", "engineering"] as const).map((format) => (
          <button
            key={format}
            type="button"
            aria-pressed={effective === format}
            disabled={!view || busy}
            onClick={() => choose(format)}
          >
            {LABEL[format]}
          </button>
        ))}
        <label>
          <input
            type="checkbox"
            checked={makeDefault}
            onChange={(e) => setMakeDefault(e.target.checked)}
          />
          Make this my default for all recipes
        </label>
        {view?.recipe_override && (
          <button type="button" disabled={busy} onClick={useDefault}>
            Use my default
          </button>
        )}
        {pending && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(pending.body, pending.operation_id)}
          >
            Retry save
          </button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {effective === "engineering" ? (
        <EngineeringTable
          document={recipe.document}
          scaled={plan?.engineering_inputs ?? null}
          scale={plan?.scale}
        />
      ) : (
        children
      )}
    </>
  );
}
