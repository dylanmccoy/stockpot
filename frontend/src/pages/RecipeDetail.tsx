import { useContext, useState } from "react";
import { AuthContext } from "../auth/context";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import { groceryApi } from "../api/grocery";
import {
  IngredientChoices,
  parseIngredientSelections,
} from "../components/IngredientChoices";
import { cookLogsApi } from "../api/cookLogs";
import type {
  AvailabilityLine,
  IngredientSelections,
  AvailabilityReport,
  AvailabilityStatus,
  RecipeIngredientRead,
  RecipeRead,
} from "../types";
import {
  ApiError,
  GENERIC_ERROR_MESSAGE,
  STOCK_CONFLICT_MESSAGE,
  isStockConflict,
} from "../lib/apiError";
import { formatAmount, formatDateTime } from "../lib/format";
import { cx } from "../lib/cx";
import {
  Badge,
  Button,
  CookLogRow,
  DataTable,
  Dialog,
  Stepper,
  useToast,
} from "../components";
import type { BadgeTone, Column } from "../components";
import styles from "./RecipeDetail.module.css";
import { type TraceSelection } from "./EngineeringTable";
import { KitchenReference } from "./KitchenReference";
import { RecipeLayout, type RecipeLayoutChoice } from "./RecipeLayout";
import { ComponentEngineeringView } from "./ComponentEngineeringView";
import { useComponentPrintSheets } from "./ComponentPrintSheets";
import { RecipePrintSheet } from "./RecipePrintSheet";
import { useRecipeFormat } from "./useRecipeFormat";

// RecipeDetail — body + multiplier (spec §10.4, body Phase 3), the availability
// table (Phase 4), the cook action (Phase 5), and the per-recipe made-history
// panel (spec §10.8, ticket 11a). Availability and cook are built against the
// spec DTO through the recipes adapter (R-2) and wired to real calls in tickets
// 16 / 17.

/** `source_url` is stored verbatim and never validated (R-14); this only decides
 *  whether to offer an "open link" affordance. Mirrors `asOpenableUrl` in
 *  RecipeForm — a few lines, kept local rather than importing across pages. */
export function asOpenableUrl(raw: string | null): string | null {
  const t = raw?.trim();
  if (!t) return null;
  try {
    const url = new URL(t);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** A recipe row's quantity, scaled by the multiplier and run through
 *  `formatQuantity` (spec §7.2), with its unit appended — never a raw float.
 *  `null` quantity (to-taste) → `""`; the caller renders "to taste" itself. */
export function scaledQuantityLabel(
  ingredient: Pick<RecipeIngredientRead, "quantity" | "unit">,
  multiplier: number,
): string {
  const { quantity, unit } = ingredient;
  if (quantity === null) return "";
  return formatAmount(quantity * multiplier, unit);
}

/** A bare amount + unit for availability copy (spec §7.2); `null`/non-finite
 *  → `""`. */
export function amountLabel(value: number | null, unit: string | null): string {
  return formatAmount(value, unit);
}

interface StatusMeta {
  tone: BadgeTone;
  /** Non-color status glyph — status is never color-only (spec §9). */
  icon: string;
  /** Badge text; `short` gets the shortfall amount appended by the caller. */
  label: string;
  /** Counted toward the "Missing N items" banner tally. `have_uncertain` is
   *  not — the household may in fact have it, just in an incomparable unit
   *  (spec §7.4). */
  countsAsMissing: boolean;
}

const STATUS_META: Record<AvailabilityStatus, StatusMeta> = {
  ok: { tone: "ok", icon: "✓", label: "Have it", countsAsMissing: false },
  short: { tone: "warn", icon: "△", label: "Short", countsAsMissing: true },
  have_uncertain: {
    tone: "warn",
    icon: "?",
    label: "Check what you have",
    countsAsMissing: false,
  },
  missing: {
    tone: "danger",
    icon: "✕",
    label: "Missing",
    countsAsMissing: true,
  },
  to_taste: {
    tone: "neutral",
    icon: "•",
    label: "To taste",
    countsAsMissing: false,
  },
};

interface AvailabilityRow {
  groupKey: string;
  item: string;
  status: AvailabilityStatus;
  /** Scaled requirement for the group, canonical unit; `"—"` for to-taste. */
  needLabel: string;
  /** Badge text — includes the shortfall amount only for `short` (§7.4). */
  statusLabel: string;
}

/** Collapse matching quantified lines into one row per `group_key` (spec §10.4).
 *  A mixed quantified/to-taste group keeps one row for each state so neither is
 *  hidden. Insertion order is preserved so the table reads like the recipe. */
export function groupAvailabilityLines(
  lines: AvailabilityLine[],
): AvailabilityRow[] {
  const order: string[] = [];
  const byKey = new Map<string, AvailabilityLine[]>();
  for (const line of lines) {
    const members = byKey.get(line.group_key);
    if (members) {
      members.push(line);
    } else {
      byKey.set(line.group_key, [line]);
      order.push(line.group_key);
    }
  }
  return order.flatMap((key) => {
    const members = byKey.get(key)!;
    const toTaste = members.filter((member) => member.status === "to_taste");
    const quantified = members.filter((member) => member.status !== "to_taste");

    const buildRow = (
      rowMembers: AvailabilityLine[],
      first: AvailabilityLine,
      rowKey: string,
    ): AvailabilityRow => ({
      groupKey: rowKey,
      item: [...new Set(rowMembers.map((member) => member.item))].join(", "),
      status: first.status,
      needLabel:
        first.status === "to_taste"
          ? "—"
          : amountLabel(first.group_need, first.group_unit) || "—",
      statusLabel:
        first.status === "short"
          ? `Short ${amountLabel(first.group_short, first.group_unit)}`.trimEnd()
          : STATUS_META[first.status].label,
    });

    if (toTaste.length > 0 && quantified.length > 0) {
      // The backend deliberately emits a group's to-taste members before its
      // quantified members. Keep both states visible instead of letting that
      // first vacuous line hide the group's real need/status.
      return [
        buildRow(toTaste, toTaste[0], `${key}|to-taste`),
        buildRow(quantified, quantified[0], `${key}|quantified`),
      ];
    }

    const first = members[0];
    return [buildRow(members, first, key)];
  });
}

const availabilityColumns: Array<Column<AvailabilityRow>> = [
  { key: "item", header: "Ingredient", render: (r) => r.item },
  { key: "need", header: "Need", align: "end", render: (r) => r.needLabel },
  {
    key: "status",
    header: "Status",
    render: (r) => (
      <span className={styles.statusCell}>
        <Badge
          tone={STATUS_META[r.status].tone}
          icon={STATUS_META[r.status].icon}
        >
          {r.statusLabel}
        </Badge>
        {r.status === "have_uncertain" && (
          <span className={styles.statusNote}>
            You have some, but in a unit we can’t compare (e.g. cans vs grams).
          </span>
        )}
      </span>
    ),
  },
];

/** Header banner (spec §10.4). `all_available` is the server's word for "every
 *  non-to-taste line is ok". When it isn't, tally the distinct groups that are
 *  genuinely short/missing; a report whose only gaps are `have_uncertain` rows
 *  gets the §7.4 "check what you have" prompt instead of a "missing" count. */
function availabilityBanner(report: AvailabilityReport): string {
  if (report.all_available) return "You have everything";
  const missing = new Set(
    report.lines
      .filter((l) => STATUS_META[l.status].countsAsMissing)
      .map((l) => l.group_key),
  ).size;
  if (missing === 0) return "Check what you have";
  return `Missing ${missing} ${missing === 1 ? "item" : "items"}`;
}

function availabilityOptions(
  id: number,
  multiplier: number,
  selections?: IngredientSelections,
) {
  return {
    queryKey: [
      "availability",
      id,
      multiplier,
      ...(selections ? [selections] : []),
    ],
    queryFn: () =>
      selections
        ? recipesApi.selectedAvailability(id, multiplier, selections)
        : recipesApi.availability(id, multiplier),
  };
}

/** Availability table (spec §10.4). Driven by the same multiplier as the
 *  ingredient list; `["availability", id, multiplier]` re-runs on each change,
 *  keeping the last result on screen while the next loads. */
function AvailabilityPanel({
  id,
  multiplier,
  selections,
}: {
  id: number;
  multiplier: number;
  selections?: IngredientSelections;
}) {
  const query = useQuery({
    ...availabilityOptions(id, multiplier, selections),
    placeholderData: selections ? undefined : keepPreviousData,
  });

  return (
    <section className={styles.section} aria-labelledby="availability-heading">
      <h2 id="availability-heading">Availability</h2>

      {query.isPending && (
        <p role="status" className={styles.muted}>
          Checking what you have…
        </p>
      )}

      {query.isError && (
        <div className={styles.panelError} role="alert">
          <p className={styles.muted}>Couldn’t check availability.</p>
          <Button variant="secondary" onClick={() => query.refetch()}>
            Retry
          </Button>
        </div>
      )}

      {query.data && (
        <>
          <p
            aria-live="polite"
            className={cx(
              styles.banner,
              query.data.all_available ? styles.bannerOk : styles.bannerWarn,
            )}
          >
            <span aria-hidden="true">
              {query.data.all_available ? "✓ " : "! "}
            </span>
            {availabilityBanner(query.data)}
          </p>
          {!!query.data.components?.length && (
            <ul aria-label="Prepared components">
              {query.data.components.map((line) => (
                <li key={line.key}>
                  {line.title} · Use {line.used} {line.unit} · Make {line.make}
                  {line.incompatible_stock &&
                    " · Stored yield uses an incompatible unit"}
                </li>
              ))}
            </ul>
          )}
          <DataTable
            caption="Per-ingredient availability at the current multiplier"
            columns={availabilityColumns}
            rows={groupAvailabilityLines(query.data.lines)}
            rowKey={(r) => r.groupKey}
            empty="No tracked ingredients to check."
          />
        </>
      )}
    </section>
  );
}

/** Cook action (spec §10.4, Phase 5). A single "mark as cooked" button plus a
 *  "deduct from inventory" toggle (on by default); the POST carries the screen's
 *  current multiplier, so a double batch deducts twice the stock. Forward-only —
 *  there is no undo affordance (R-12). Built against the spec DTO through the
 *  recipes adapter; wired to real calls in ticket 17. */
function CookPanel({
  id,
  multiplier,
  selections,
  ready,
}: {
  id: number;
  multiplier: number;
  selections?: IngredientSelections;
  ready: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [deduct, setDeduct] = useState(true);

  // The availability table and Inventory screen both read from stock; a cook
  // (or a failed cook that may have half-applied) makes them stale.
  const invalidateStockViews = () => {
    void queryClient.invalidateQueries({ queryKey: ["availability", id] });
    void queryClient.invalidateQueries({ queryKey: ["inventory"] });
  };

  const cook = useMutation({
    mutationFn: () =>
      recipesApi.cook(id, {
        multiplier,
        deduct,
        ...(selections ? { selections } : {}),
      }),
    onSuccess: () => {
      // Every stock- and history-derived view is now stale (spec §10.4).
      invalidateStockViews();
      void queryClient.invalidateQueries({ queryKey: ["cook-logs"] });
      void queryClient.invalidateQueries({
        queryKey: ["recipe-cook-logs", id],
      });
      toast.show("Cooked — logged to your history.", { variant: "success" });
    },
    onError: (err: unknown) => {
      if (isStockConflict(err)) {
        // R-11: refetch what the deduction would have touched, ask for a retry.
        invalidateStockViews();
        toast.show(STOCK_CONFLICT_MESSAGE, { variant: "error" });
      } else {
        toast.show(GENERIC_ERROR_MESSAGE, { variant: "error" });
      }
    },
  });

  return (
    <section className={styles.section} aria-labelledby="cook-heading">
      <h2 id="cook-heading">Cook</h2>
      <div className={styles.cookBar}>
        <Button
          loading={cook.isPending}
          disabled={!ready}
          onClick={() => cook.mutate()}
        >
          {deduct ? "Mark as cooked & update inventory" : "Mark as cooked"}
        </Button>
        <label className={styles.deductToggle}>
          <input
            type="checkbox"
            checked={deduct}
            onChange={(e) => setDeduct(e.target.checked)}
          />
          Deduct from inventory
        </label>
      </div>
    </section>
  );
}

/** Per-recipe made-history panel (spec §10.8) — lives inside RecipeDetail, not
 *  its own route. Lists every cook of this recipe, newest first, unpaginated,
 *  with no recipe-title column. Shares `CookLogRow` with the global `/history`
 *  feed (ticket 11b). The `["recipe-cook-logs", id]` key is invalidated by a
 *  cook in `CookPanel` above. */
function HistoryPanel({ id }: { id: number }) {
  const query = useQuery({
    queryKey: ["recipe-cook-logs", id],
    queryFn: () => cookLogsApi.byRecipe(id),
  });

  // Server order is `cooked_at DESC, id DESC`; sort defensively so "newest
  // first" holds even if that ever slips (matches the ingredient sort above).
  const logs = query.data
    ? [...query.data].sort(
        (a, b) =>
          Date.parse(b.cooked_at) - Date.parse(a.cooked_at) || b.id - a.id,
      )
    : [];

  return (
    <section className={styles.section} aria-labelledby="history-heading">
      <h2 id="history-heading">Made history</h2>

      {query.isPending && (
        <p role="status" className={styles.muted}>
          Loading history…
        </p>
      )}

      {query.isError && (
        <div className={styles.panelError} role="alert">
          <p className={styles.muted}>Couldn’t load this recipe’s history.</p>
          <Button variant="secondary" onClick={() => query.refetch()}>
            Retry
          </Button>
        </div>
      )}

      {query.data &&
        (logs.length === 0 ? (
          <p className={styles.muted}>Cook this recipe to start its history.</p>
        ) : (
          <>
            <p className={styles.muted}>
              Cooked {logs.length} {logs.length === 1 ? "time" : "times"} · last{" "}
              {formatDateTime(logs[0].cooked_at)}
            </p>
            <ul className={styles.history}>
              {logs.map((log) => (
                <CookLogRow key={log.id} log={log} />
              ))}
            </ul>
          </>
        ))}
    </section>
  );
}

function NotFoundPanel() {
  return (
    <section className={styles.panel} role="alert">
      <h1>Recipe not found</h1>
      <p className={styles.muted}>This recipe may have been deleted.</p>
      <Link to="/">Back to recipes</Link>
    </section>
  );
}

export default function RecipeDetail() {
  const { id } = useParams();
  const numeric = Number(id);
  if (!id || !Number.isInteger(numeric) || numeric <= 0) {
    return <NotFoundPanel />;
  }
  // Remount on id change so the multiplier resets to 1 on every visit to the
  // screen (spec §10.4 — a stale remembered multiplier is a footgun).
  return <RecipeDetailView key={id} id={numeric} />;
}

function RecipeDetailView({ id }: { id: number }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [searchParams, setSearchParams] = useSearchParams();
  const user = useContext(AuthContext)?.user;
  const selections = parseIngredientSelections(searchParams.get("selections"));
  const [showActions, setShowActions] = useState(false);
  const [traceSelection, setTraceSelection] = useState<TraceSelection | null>(
    null,
  );
  const [showInventory, setShowInventory] = useState(false);
  const [recipeLayout, setRecipeLayout] = useState<RecipeLayoutChoice>("auto");
  const setSelections = (next: IngredientSelections) => {
    const dishKey = searchParams.get("mealDish");
    if (user && dishKey) {
      try {
        const key = `recipe.meals.run.${user.id}`;
        const stored = window.sessionStorage.getItem(key);
        if (stored) {
          const run = JSON.parse(stored) as {
            draft: Array<{
              key: string;
              recipeId: number;
              selections?: IngredientSelections;
            }>;
          };
          const dish = run.draft.find(
            (entry) => entry.key === dishKey && entry.recipeId === id,
          );
          if (dish) {
            dish.selections = next;
            window.sessionStorage.setItem(key, JSON.stringify(run));
          }
        }
      } catch {
        // The recipe can still be used if session storage is unavailable.
      }
    }
    const params = new URLSearchParams(searchParams);
    if (Object.keys(next).length)
      params.set("selections", JSON.stringify(next));
    else params.delete("selections");
    setSearchParams(params, { replace: true });
  };
  const requestedMultiplier = Number(searchParams.get("multiplier"));
  const [multiplier, setMultiplier] = useState(
    Number.isFinite(requestedMultiplier) && requestedMultiplier > 0
      ? requestedMultiplier
      : 1,
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const presentation = useRecipeFormat(id, user?.id);
  const format = presentation.format;

  // One query per screen; request cancellation buys nothing here, so the
  // adapter's optional `signal` is left unused (matches RecipeList).
  const query = useQuery({
    queryKey: ["recipe", id],
    queryFn: () => recipesApi.get(id),
  });

  const componentPlan = useQuery({
    queryKey: ["recipe-components", id],
    queryFn: () => recipesApi.components(id),
    enabled: Boolean(query.data?.components?.length),
  });

  const componentPrint = useComponentPrintSheets(
    componentPlan.data,
    multiplier,
    format === "engineering" ? "engineering" : "traditional",
  );
  const hasScaling =
    !!query.data &&
    (query.data.ingredients.some(
      (row) => row.scaling && row.scaling.mode !== "linear",
    ) ||
      query.data.step_actions.some((action) => action?.scaling));
  const hasChoices =
    Object.keys(selections).length > 0 ||
    !!query.data?.ingredients.some(
      (row) => row.optional || row.alternatives?.length,
    );
  const resolved = useQuery({
    queryKey: ["recipe-resolved", id, selections, hasScaling ? multiplier : 1],
    queryFn: () =>
      recipesApi.resolve(id, selections, hasScaling ? multiplier : 1),
    enabled: hasChoices || hasScaling,
  });
  const inventory = useQuery({
    ...availabilityOptions(id, multiplier, hasChoices ? selections : undefined),
    enabled:
      format === "engineering" &&
      (!!query.data?.step_actions.some(Boolean) ||
        !!query.data?.components?.length) &&
      showInventory &&
      (!(hasChoices || hasScaling) || resolved.isSuccess),
  });
  const saveDefaults = useMutation({
    mutationFn: () =>
      recipesApi.saveIngredientDefaults(id, query.data!.updated_at, selections),
    onSuccess: async (recipe) => {
      queryClient.setQueryData(["recipe", id], recipe);
      await queryClient.invalidateQueries({
        queryKey: ["recipe-resolved", id],
      });
      void queryClient.invalidateQueries({ queryKey: ["availability", id] });
      setSelections({});
      toast.show("Recipe defaults saved.", { variant: "success" });
    },
    onError: () =>
      toast.show("Could not save recipe defaults. Reload and try again.", {
        variant: "error",
      }),
  });
  const groceries = useMutation({
    mutationFn: () =>
      groceryApi.create({
        recipe_ids: [id],
        multipliers: { [id]: multiplier },
        selections: { [id]: selections },
      }),
    onSuccess: (list) => {
      void queryClient.invalidateQueries({ queryKey: ["grocery"] });
      navigate(`/groceries/${list.id}`);
    },
    onError: () =>
      toast.show("Could not create the grocery list.", { variant: "error" }),
  });

  const del = useMutation({
    mutationFn: () => recipesApi.remove(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["recipes"] });
      navigate("/");
    },
    onError: () => {
      setConfirmOpen(false);
      toast.show(GENERIC_ERROR_MESSAGE, { variant: "error" });
    },
  });

  if (query.isPending) {
    return (
      <section className={styles.page} aria-busy="true">
        <p role="status" className="sr-only">
          Loading recipe…
        </p>
        <div className={styles.skeleton} aria-hidden="true" />
      </section>
    );
  }

  if (query.isError) {
    const notFound =
      query.error instanceof ApiError && query.error.status === 404;
    if (notFound) return <NotFoundPanel />;
    return (
      <section className={styles.panel} role="alert">
        <p>
          {query.error instanceof Error
            ? query.error.message
            : "Could not load this recipe."}
        </p>
        <Button variant="secondary" onClick={() => query.refetch()}>
          Retry
        </Button>
      </section>
    );
  }

  if (presentation.loading) {
    return <p role="status">Loading format preferences…</p>;
  }

  const recipe: RecipeRead = query.data;
  const hasEngineering =
    recipe.step_actions.some(Boolean) || Boolean(recipe.components?.length);
  const showEngineering = format === "engineering" && hasEngineering;
  const printReady =
    (!(hasChoices || hasScaling) || resolved.isSuccess) &&
    (!recipe.components?.length ||
      (componentPlan.isSuccess && componentPrint.ready));
  const openUrl = asOpenableUrl(recipe.source_url);
  // The API returns ingredients ordered by position; sort defensively so the
  // screen still reads top-to-bottom if that ever slips (ticket: "in order").
  const ingredients = [
    ...(hasChoices || hasScaling
      ? (resolved.data?.ingredients ?? [])
      : recipe.ingredients),
  ].sort((a, b) => a.position - b.position);
  // The resolved response keeps the original step and ingredient identities,
  // even when an optional step is omitted or an ingredient is substituted.
  const displayRecipe: RecipeRead =
    (hasChoices || hasScaling) && resolved.data
      ? {
          ...recipe,
          ...resolved.data,
          allocation_balances: (recipe.allocation_balances ?? []).flatMap(
            (balance) => {
              if (!resolved.data.step_ids.includes(balance.step_id)) return [];
              if (balance.source === "result") {
                return resolved.data.step_ids.includes(balance.source_id)
                  ? [
                      hasScaling
                        ? {
                            ...balance,
                            remaining:
                              balance.remaining *
                              ((resolved.data.step_actions[
                                resolved.data.step_ids.indexOf(
                                  balance.source_id,
                                )
                              ]?.output_quantity ?? 0) /
                                (recipe.step_actions[
                                  recipe.step_ids.indexOf(balance.source_id)
                                ]?.output_quantity || 1)),
                          }
                        : balance,
                    ]
                  : [];
              }
              const original = recipe.ingredients.find(
                (row) => row.id === balance.source_id,
              );
              const chosen = resolved.data.ingredients.find(
                (row) => row.id === balance.source_id,
              );
              if (!original || !chosen) return [];
              if (
                original.quantity === chosen.quantity &&
                original.unit === chosen.unit
              )
                return [balance];
              if (!original.quantity || chosen.quantity === null) return [];
              return [
                {
                  ...balance,
                  remaining:
                    (balance.remaining / original.quantity) * chosen.quantity,
                  unit: chosen.unit,
                },
              ];
            },
          ),
        }
      : recipe;

  const meta: Array<[string, string]> = [];
  if (recipe.cuisine) meta.push(["Cuisine", recipe.cuisine]);
  if (recipe.servings !== null) {
    meta.push(["Servings", String(recipe.servings)]);
  }
  if (recipe.prep_time !== null) {
    meta.push(["Prep", `${recipe.prep_time} min`]);
  }
  if (recipe.cook_time !== null) {
    meta.push(["Cook", `${recipe.cook_time} min`]);
  }

  return (
    <section className={cx(styles.page, showEngineering && styles.widePage)}>
      {printReady && (
        <RecipePrintSheet
          sheets={[
            ...componentPrint.sheets,
            {
              recipe: displayRecipe,
              multiplier: hasScaling ? 1 : multiplier,
              servings:
                recipe.servings === null ? null : recipe.servings * multiplier,
              format: showEngineering ? "engineering" : "traditional",
              referenceScope: recipe.components?.length ? "A" : undefined,
              heading: recipe.components?.length
                ? "Final assembly · " + recipe.title
                : undefined,
            },
          ]}
        />
      )}
      <header className={styles.head}>
        <h1>{recipe.title}</h1>
        <Button
          variant="secondary"
          disabled={!printReady}
          onClick={() => window.print()}
        >
          Print or save PDF
        </Button>
        {Boolean(recipe.components?.length) &&
          !printReady &&
          !componentPrint.failed &&
          !componentPlan.isError &&
          !componentPlan.data?.repairs.length &&
          (!(hasChoices || hasScaling) || !resolved.isError) && (
            <p role="status">Preparing linked methods for printing…</p>
          )}
        {componentPrint.failed && (
          <p role="alert">
            Could not load linked methods for printing.{" "}
            <Button variant="secondary" onClick={componentPrint.retry}>
              Retry
            </Button>
          </p>
        )}
        {(!(hasChoices || hasScaling) || resolved.isSuccess) && (
          <KitchenReference title={recipe.title}>
            {(monochrome) => (
              <>
                {showEngineering ? (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={showInventory}
                        onChange={(event) =>
                          setShowInventory(event.target.checked)
                        }
                      />{" "}
                      Show inventory availability
                    </label>
                    {showInventory && inventory.isLoading && (
                      <p role="status">Checking inventory...</p>
                    )}
                    {showInventory && inventory.isError && (
                      <p role="alert">
                        Could not check inventory.{" "}
                        <Button
                          variant="secondary"
                          onClick={() => inventory.refetch()}
                        >
                          Retry
                        </Button>
                      </p>
                    )}
                    {componentPlan.data?.batches.length ? (
                      <ComponentEngineeringView
                        recipe={recipe}
                        plan={componentPlan.data}
                        multiplier={multiplier}
                        selections={selections}
                        referenceMode
                        monochrome={monochrome}
                        layout={recipeLayout}
                        onLayoutChange={setRecipeLayout}
                        inventoryLines={
                          showInventory && inventory.isSuccess
                            ? inventory.data.lines
                            : undefined
                        }
                      />
                    ) : (
                      <RecipeLayout
                        inventoryLines={
                          showInventory && inventory.isSuccess
                            ? inventory.data.lines
                            : undefined
                        }
                        referenceMode
                        monochrome={monochrome}
                        layout={recipeLayout}
                        onLayoutChange={setRecipeLayout}
                        recipe={displayRecipe}
                        selection={traceSelection}
                        onSelectionChange={setTraceSelection}
                        multiplier={hasScaling ? 1 : multiplier}
                        quantityLabel={scaledQuantityLabel}
                      />
                    )}
                  </>
                ) : (
                  <section aria-label="Recipe instructions">
                    <h2>Ingredients</h2>
                    <ul>
                      {ingredients.map((ing) => (
                        <li key={ing.id}>
                          {[
                            scaledQuantityLabel(
                              ing,
                              hasScaling ? 1 : multiplier,
                            ) || "To taste",
                            ing.item,
                            ing.note?.trim().toLowerCase() !== "to taste"
                              ? ing.note
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </li>
                      ))}
                    </ul>
                    <h2>Steps</h2>
                    <ol>
                      {displayRecipe.steps.map((step, index) => {
                        const action = displayRecipe.step_actions[index];
                        return (
                          <li key={displayRecipe.step_ids[index] ?? index}>
                            {step}
                            {action && (
                              <p>
                                {[
                                  action.label,
                                  ...action.equipment,
                                  action.temperature,
                                  action.active_minutes === null
                                    ? null
                                    : `${action.active_minutes} min active`,
                                  action.passive_minutes === null
                                    ? null
                                    : `${action.passive_minutes} min waiting`,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            )}
                            {(displayRecipe.allocation_balances ?? [])
                              .filter(
                                (balance) =>
                                  balance.step_id ===
                                  displayRecipe.step_ids[index],
                              )
                              .map((balance) => (
                                <small key={balance.source + balance.source_id}>
                                  {" "}
                                  ·{" "}
                                  {amountLabel(
                                    balance.remaining *
                                      (hasScaling ? 1 : multiplier),
                                    balance.unit,
                                  ) || "0 units"}{" "}
                                  remaining
                                </small>
                              ))}
                          </li>
                        );
                      })}
                    </ol>
                  </section>
                )}
                {recipe.notes.trim() && (
                  <section>
                    <h2>Notes</h2>
                    <p>{recipe.notes}</p>
                  </section>
                )}
              </>
            )}
          </KitchenReference>
        )}
        {recipe.step_actions?.some(
          (action) => action?.repair_needs?.length,
        ) && (
          <p role="status">
            This recipe has links that need repair. Edit the recipe to resolve
            them.
          </p>
        )}
        <Link
          to={{
            pathname: "/cooking/new",
            search: new URLSearchParams({
              recipe: String(id),
              multiplier: String(multiplier),
              selections: JSON.stringify(selections),
            }).toString(),
          }}
        >
          Start self-paced cooking
        </Link>
        <Link to={`/conversions/new?recipe=${id}`}>Review conversion</Link>
        <Link to={`/recipes/${id}/provenance`}>Conversion provenance</Link>
        <Button variant="danger" onClick={() => setConfirmOpen(true)}>
          Delete recipe
        </Button>
      </header>

      {meta.length > 0 && (
        <dl className={styles.meta}>
          {meta.map(([term, value]) => (
            <div key={term} className={styles.metaItem}>
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}

      {recipe.source_url && (
        <p className={styles.source}>
          {openUrl ? (
            <a href={openUrl} target="_blank" rel="noreferrer">
              Open source link
            </a>
          ) : (
            <span>Source: {recipe.source_url}</span>
          )}
        </p>
      )}

      <div
        className={styles.formatControls}
        role="group"
        aria-label="Recipe format"
      >
        <Button
          variant="secondary"
          aria-pressed={format === "traditional"}
          onClick={() => presentation.select("traditional")}
        >
          Traditional
        </Button>
        <Button
          variant="secondary"
          aria-pressed={format === "engineering"}
          onClick={() => presentation.select("engineering")}
        >
          Engineering
        </Button>
      </div>
      {presentation.canSave && (
        <div className={styles.formatControls}>
          <Button variant="secondary" onClick={presentation.setDefault}>
            Set as my default
          </Button>
          {presentation.override && (
            <Button variant="secondary" onClick={presentation.clear}>
              Use default for this recipe
            </Button>
          )}
        </div>
      )}
      {presentation.loadError && (
        <p role="alert">
          Could not load format preferences.{" "}
          <Button variant="secondary" onClick={() => void presentation.retry()}>
            Retry format preferences
          </Button>
        </p>
      )}
      {!!recipe.components?.length &&
        (!showEngineering ||
          componentPlan.isError ||
          !!componentPlan.data?.repairs.length) && (
          <section className={styles.section} aria-label="Linked recipes">
            <h2>Linked recipes</h2>
            {componentPlan.isError && (
              <p role="alert">
                Could not load linked recipes.{" "}
                <Button
                  variant="secondary"
                  onClick={() => void componentPlan.refetch()}
                >
                  Retry
                </Button>
              </p>
            )}
            {componentPlan.data?.repairs.map((repair) => (
              <p role="alert" key={repair.message}>
                {repair.message}{" "}
                <Link to={`/recipes/${repair.recipe_id}/edit`}>
                  Repair recipe
                </Link>
              </p>
            ))}
            {!showEngineering &&
              componentPlan.data?.batches.map((batch) => (
                <details key={batch.path}>
                  <summary>
                    {batch.path} · {batch.title} ·{" "}
                    {Number(
                      (batch.required_amount * multiplier).toPrecision(6),
                    )}{" "}
                    {batch.yield_unit} required
                  </summary>
                  <p>
                    Recipe yield: {batch.yield_quantity} {batch.yield_unit}
                  </p>
                  <Link
                    to={`/recipes/${batch.recipe_id}?multiplier=${batch.multiplier * multiplier}`}
                  >
                    Open linked method
                  </Link>
                  <ol>
                    {batch.steps.map((step, index) => (
                      <li key={index}>{step}</li>
                    ))}
                  </ol>
                </details>
              ))}
          </section>
        )}
      {format === "engineering" && !hasEngineering && (
        <section
          className={styles.section}
          aria-label="Set up engineering view"
        >
          <p>
            This recipe has no linked actions yet. Its traditional instructions
            remain available.
          </p>
          <Link to={`/recipes/${id}/edit`}>Link steps manually</Link>
        </section>
      )}
      {hasChoices && (
        <>
          <IngredientChoices
            ingredients={recipe.ingredients}
            selections={selections}
            onChange={setSelections}
          />
          {Object.keys(selections).length > 0 && (
            <Button
              variant="secondary"
              disabled={!resolved.isSuccess}
              loading={saveDefaults.isPending}
              onClick={() => saveDefaults.mutate()}
            >
              Save choices as recipe defaults
            </Button>
          )}
        </>
      )}
      {(hasChoices || hasScaling) && resolved.isPending && (
        <p role="status">Updating ingredient choices…</p>
      )}
      {(hasChoices || hasScaling) && resolved.isError && (
        <div role="alert">
          <p>Could not resolve these ingredient choices.</p>
          <Button variant="secondary" onClick={() => setSelections({})}>
            Restore current recipe defaults
          </Button>
        </div>
      )}
      {showEngineering ? (
        <div className={styles.section}>
          <Stepper
            label="Multiplier"
            value={multiplier}
            onChange={setMultiplier}
          />
          <label>
            <input
              type="checkbox"
              checked={showInventory}
              onChange={(event) => setShowInventory(event.target.checked)}
            />{" "}
            Show inventory availability
          </label>
          {showInventory && inventory.isLoading && (
            <p role="status">Checking inventory...</p>
          )}
          {showInventory && inventory.isError && (
            <p role="alert">
              Could not check inventory.{" "}
              <Button variant="secondary" onClick={() => inventory.refetch()}>
                Retry
              </Button>
            </p>
          )}
          {(!(hasChoices || hasScaling) || resolved.isSuccess) &&
            (componentPlan.data?.batches.length ? (
              <ComponentEngineeringView
                recipe={recipe}
                plan={componentPlan.data}
                multiplier={multiplier}
                selections={selections}
                layout={recipeLayout}
                onLayoutChange={setRecipeLayout}
                inventoryLines={
                  showInventory && inventory.isSuccess
                    ? inventory.data.lines
                    : undefined
                }
              />
            ) : (
              <RecipeLayout
                inventoryLines={
                  showInventory && inventory.isSuccess
                    ? inventory.data.lines
                    : undefined
                }
                layout={recipeLayout}
                onLayoutChange={setRecipeLayout}
                recipe={displayRecipe}
                selection={traceSelection}
                onSelectionChange={setTraceSelection}
                multiplier={hasScaling ? 1 : multiplier}
                quantityLabel={scaledQuantityLabel}
              />
            ))}
        </div>
      ) : (
        <section
          className={styles.section}
          aria-labelledby="ingredients-heading"
        >
          <div className={styles.sectionHead}>
            <h2 id="ingredients-heading">Ingredients</h2>
            <Stepper
              label="Multiplier"
              value={multiplier}
              onChange={setMultiplier}
            />
          </div>
          <ul className={styles.ingredients}>
            {ingredients.map((ing) => {
              const qty = scaledQuantityLabel(ing, hasScaling ? 1 : multiplier);
              const note = ing.note?.trim();
              return (
                <li key={ing.id} className={styles.ingredient}>
                  {qty && <span className={styles.qty}>{qty}</span>}
                  <span className={styles.item}>{ing.item}</span>
                  {ing.quantity === null && (
                    <span className={styles.note}>to taste</span>
                  )}
                  {note && note.toLowerCase() !== "to taste" && (
                    <span className={styles.note}>{note}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!showEngineering && (
        <AvailabilityPanel
          id={id}
          multiplier={multiplier}
          selections={hasChoices ? selections : undefined}
        />
      )}

      <CookPanel
        id={id}
        multiplier={multiplier}
        selections={hasChoices ? selections : undefined}
        ready={!hasChoices || resolved.isSuccess}
      />
      {(hasChoices || hasScaling) && (
        <Button
          variant="secondary"
          disabled={!resolved.isSuccess}
          loading={groceries.isPending}
          onClick={() => groceries.mutate()}
        >
          Create grocery list
        </Button>
      )}

      {!!recipe.allocation_issues?.length && (
        <section
          className={styles.section}
          aria-label="Quantity allocation warnings"
        >
          <h2>Quantity allocation warnings</h2>
          <ul>
            {recipe.allocation_issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </section>
      )}
      {!showEngineering && Boolean(displayRecipe.steps.length) && (
        <section className={styles.section} aria-labelledby="steps-heading">
          <h2 id="steps-heading">Steps</h2>
          {displayRecipe.step_actions?.some(Boolean) && (
            <label>
              <input
                type="checkbox"
                checked={showActions}
                onChange={(e) => setShowActions(e.target.checked)}
              />
              Show action details
            </label>
          )}
          <ol className={styles.steps}>
            {displayRecipe.steps.map((step, i) => {
              const action = displayRecipe.step_actions?.[i];
              return (
                <li key={i}>
                  {step}
                  {(displayRecipe.allocation_balances ?? [])
                    .filter(
                      (balance) =>
                        balance.step_id === displayRecipe.step_ids[i],
                    )
                    .map((balance) => (
                      <small key={balance.source + balance.source_id}>
                        {" · "}
                        {amountLabel(
                          balance.remaining * (hasScaling ? 1 : multiplier),
                          balance.unit,
                        ) || "0 units"}{" "}
                        remaining
                      </small>
                    ))}
                  {showActions && action && (
                    <p>
                      {[
                        action.label,
                        ...action.ingredient_ids.flatMap((identity) => {
                          const ingredient = ingredients.find(
                            (row) => row.id === identity,
                          );
                          return ingredient ? [ingredient.item] : [];
                        }),
                        ...action.equipment,
                        action.temperature,
                        (action.batch_count ?? 1) > 1
                          ? `${action.batch_count} batches`
                          : null,
                        action.active_minutes === null
                          ? null
                          : `${action.active_minutes} min active`,
                        action.passive_minutes === null
                          ? null
                          : `${action.passive_minutes} min waiting`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {recipe.notes.trim() && (
        <section className={styles.section} aria-labelledby="notes-heading">
          <h2 id="notes-heading">Notes</h2>
          <p className={styles.notes}>{recipe.notes}</p>
        </section>
      )}

      <HistoryPanel id={id} />

      <Dialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Delete this recipe?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() => del.mutate()}
            >
              Delete
            </Button>
          </>
        }
      >
        <p>
          “{recipe.title}” will be permanently removed. This can’t be undone.
        </p>
      </Dialog>
    </section>
  );
}
