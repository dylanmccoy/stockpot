import {
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { recipesApi } from "../api/recipes";
import type {
  ScalingRule,
  RecipeCreate,
  RecipeComponent,
  RecipeIngredientElement,
  RecipeIngredientIn,
  RecipeIngredientRead,
  RecipeRead,
  RecipeUpdate,
  RecipeStepIn,
} from "../types";
import {
  Button,
  Dialog,
  Field,
  Input,
  Textarea,
  useToast,
} from "../components";
import {
  ApiError,
  GENERIC_ERROR_MESSAGE,
  hasInlineFormError,
  useFormErrors,
} from "../lib/apiError";
import { parseIngredients } from "../lib/parseIngredients";
import {
  parseIngredientLine,
  type ParsedIngredientLine,
} from "../lib/parseIngredientLine";
import styles from "./RecipeForm.module.css";
import { MentionTextarea } from "./MentionTextarea";
import { DiagramConnections } from "./DiagramConnections";
import { connectDiagram } from "./diagramConnectionRules";
import { renameMentions } from "./stepMentions";
import type { MentionDraft } from "./RecipeActionEditor";
import { ScalingEditor } from "./ScalingEditor";
import { RecipeComponentsEditor } from "./RecipeComponentsEditor";
import {
  emptyAction,
  RecipeActionEditor,
  type ActionDraft,
} from "./RecipeActionEditor";

// ── Draft model ────────────────────────────────────────────────────────────
// The form holds everything as strings; `buildRecipeCreate` is the single
// place drafts turn into the POST body (spec §10.3). Row/step identity is a
// local uid — never the server row id (R-16) — so reorder/remove keep React
// keys stable.

let seq = 0;
const uid = () => `r${++seq}`;

export interface IngredientDraft {
  scaling?: ScalingRule | null;
  scalingChanged?: boolean;
  uid: string;
  serverId: number | null;
  choices?: {
    optional: boolean;
    defaultIncluded: boolean;
    defaultAlternative: string | null;
    alternatives: Array<{
      id: string;
      item: string;
      quantity: string;
      unit: string;
    }>;
  };
  quantity: string;
  unit: string;
  item: string;
  note: string;
  /** How the row entered the table. A `paste` row that is still `pristine`
   *  serializes as a bare string element — the server re-parses it and keeps
   *  `raw_text`. Any edit (via `setRow`) flips `pristine` off, and the row
   *  then serializes as an object like a hand-entered one (spec §10.3). */
  origin: "manual" | "paste";
  pristine: boolean;
  /** The exact pasted line, sent verbatim as the string element. `""` for
   *  hand-entered rows. */
  raw: string;
}

export interface StepDraft {
  uid: string;
  serverId: number | null;
  text: string;
  action?: ActionDraft | null;
}

function renameStepMentions(
  step: StepDraft,
  source: MentionDraft["source"],
  id: string,
  name: string,
): StepDraft {
  if (!step.action?.mentions?.some((m) => m.source === source && m.uid === id))
    return step;
  const renamed = renameMentions(
    step.text,
    step.action.mentions,
    source,
    id,
    name,
  );
  return {
    ...step,
    text: renamed.text,
    action: { ...step.action, mentions: renamed.mentions },
  };
}

export interface RecipeFormState {
  revision?: string;
  recipeId?: number;
  yieldQuantity?: string;
  yieldUnit?: string;
  components?: RecipeComponent[];
  title: string;
  cuisine: string;
  servings: string;
  prepTime: string;
  cookTime: string;
  sourceUrl: string;
  notes: string;
  tags: string[];
  steps: StepDraft[];
  ingredients: IngredientDraft[];
}

type Removal = {
  kind: "ingredient" | "step" | "output" | "stepAction";
  uid: string;
  actionAfter?: ActionDraft | null;
};

function affectedBy(step: StepDraft, removal: Removal): boolean {
  return affectedConnections(step, removal).length > 0;
}

function affectedConnections(step: StepDraft, removal: Removal): string[] {
  const action = step.action;
  if (!action || (step.uid === removal.uid && removal.kind !== "ingredient"))
    return [];
  if (removal.kind === "ingredient")
    return action.ingredientUids.includes(removal.uid) ? ["ingredient"] : [];
  return [
    ...(action.inputStepUids.includes(removal.uid) ? ["result"] : []),
    ...(removal.kind === "step" && action.prerequisiteUids.includes(removal.uid)
      ? ["prerequisite"]
      : []),
  ];
}

const blankIngredient = (): IngredientDraft => ({
  uid: uid(),
  serverId: null,
  quantity: "",
  unit: "",
  item: "",
  note: "",
  origin: "manual",
  pristine: false,
  raw: "",
});

/** A pasted string element is truncated to 200 chars server-side before it is
 *  parsed (spec §5) — Python slices by code point, so mirror that with
 *  `Array.from` rather than `String.slice` (UTF-16 units). */
const PASTED_LINE_MAX = 200;
const truncateLine = (raw: string): string =>
  Array.from(raw).slice(0, PASTED_LINE_MAX).join("");

interface PastePreviewRow extends ParsedIngredientLine {
  /** the exact (already truncated) line the server will keep as `raw_text` */
  line: string;
}

/** A previewed paste row → a `pristine` ingredient row. Its cells are seeded
 *  from the same mirror parse the preview showed (spec §7.1, §10.3); while
 *  pristine it serializes back to `line`, not an object. */
function pastedIngredient(row: PastePreviewRow): IngredientDraft {
  return {
    uid: uid(),
    serverId: null,
    quantity: quantityToInput(row.quantity),
    unit: row.unit ?? "",
    item: row.item,
    note: row.note ?? "",
    origin: "paste",
    pristine: true,
    raw: row.line,
  };
}

const blankStep = (): StepDraft => ({ uid: uid(), serverId: null, text: "" });

function emptyState(): RecipeFormState {
  return {
    title: "",
    cuisine: "",
    servings: "",
    prepTime: "",
    cookTime: "",
    sourceUrl: "",
    notes: "",
    tags: [],
    steps: [],
    ingredients: [blankIngredient()],
  };
}

/** A stored ingredient row → an editable draft. A row the server kept from a
 *  pasted line (`raw_text` set) comes back `pristine` under `origin: "paste"`,
 *  so leaving it untouched re-sends that same string on the next PUT; any edit
 *  clears `pristine` and it serializes as an object like a hand-entered row.
 *  A structured row (`raw_text: null`) is a `manual` draft. */
function ingredientReadToDraft(row: RecipeIngredientRead): IngredientDraft {
  const pasted = row.raw_text !== null;
  return {
    uid: uid(),
    serverId: row.id,
    scaling: row.scaling,
    // exact stored value — the paste preview's short formatter would round a
    // high-precision quantity (e.g. 0.123456789) and a later PUT full-replace
    // would silently persist the rounded number (spec §10.3).
    quantity: numToField(row.quantity),
    unit: row.unit ?? "",
    item: row.item,
    note: row.note ?? "",
    origin: pasted ? "paste" : "manual",
    pristine: pasted,
    raw: row.raw_text ?? "",
    choices:
      row.optional || row.alternatives?.length
        ? {
            optional: row.optional ?? false,
            defaultIncluded: row.default_included ?? true,
            defaultAlternative: row.default_alternative ?? null,
            alternatives: (row.alternatives ?? []).map((alt) => ({
              id: alt.id,
              item: alt.item,
              quantity: numToField(alt.quantity ?? null),
              unit: alt.unit ?? "",
            })),
          }
        : undefined,
  };
}

/** `RecipeRead` → an edit-mode draft (spec §10.3). Every row/step gets a fresh
 *  local uid — never the server `id` (R-16) — so the id churn a PUT full-replace
 *  causes can't break the table's React keys. Dropping a row/step from the draft
 *  just omits it from the next full-replace body. */
export function recipeToState(recipe: RecipeRead): RecipeFormState {
  const ingredients = recipe.ingredients.length
    ? recipe.ingredients.map(ingredientReadToDraft)
    : [blankIngredient()];
  const stepUids = recipe.steps.map(() => uid());
  return {
    revision: recipe.updated_at,
    recipeId: recipe.id,
    ...(recipe.components !== undefined
      ? {
          yieldQuantity: numToField(recipe.yield_quantity ?? null),
          yieldUnit: recipe.yield_unit ?? "",
          components: recipe.components,
        }
      : {}),
    title: recipe.title,
    cuisine: recipe.cuisine ?? "",
    servings: numToField(recipe.servings),
    prepTime: numToField(recipe.prep_time),
    cookTime: numToField(recipe.cook_time),
    sourceUrl: recipe.source_url ?? "",
    notes: recipe.notes,
    tags: [...recipe.tags],
    steps: recipe.steps.map((text, index) => {
      const action = recipe.step_actions?.[index];
      return {
        uid: stepUids[index],
        serverId: recipe.step_ids[index] ?? null,
        text,
        action: action
          ? {
              outputQuantity:
                action.output_quantity === null ||
                action.output_quantity === undefined
                  ? ""
                  : String(action.output_quantity),
              outputUnit: action.output_unit ?? "",
              allocations: (action.allocations ?? []).flatMap((a) => {
                const uid =
                  a.source === "ingredient"
                    ? ingredients.find((row) => row.serverId === a.source_id)
                        ?.uid
                    : stepUids[recipe.step_ids.indexOf(a.source_id ?? -1)];
                return uid
                  ? [
                      {
                        source: a.source,
                        uid,
                        mode: a.mode,
                        amount:
                          a.amount === null || a.amount === undefined
                            ? ""
                            : String(a.amount),
                        unit: a.unit ?? "",
                      },
                    ]
                  : [];
              }),
              mentions: (action.mentions ?? []).flatMap((m) => {
                const uid =
                  m.source === "ingredient"
                    ? ingredients.find((r) => r.serverId === m.source_id)?.uid
                    : stepUids[recipe.step_ids.indexOf(m.source_id)];
                return uid
                  ? [{ source: m.source, uid, start: m.start, end: m.end }]
                  : [];
              }),
              label: action.label,
              repairNeeds: action.repair_needs ?? [],
              scaling: action.scaling,
              outputName: action.output_name ?? "",
              inputStepUids: (action.input_step_ids ?? []).flatMap((id) => {
                const index = recipe.step_ids.indexOf(id);
                return index < 0 ? [] : [stepUids[index]];
              }),
              prerequisiteUids: (action.prerequisite_step_ids ?? []).flatMap(
                (id) => {
                  const index = recipe.step_ids.indexOf(id);
                  return index < 0 ? [] : [stepUids[index]];
                },
              ),
              ingredientUids: action.ingredient_ids.flatMap((id) => {
                const row = ingredients.find((item) => item.serverId === id);
                return row ? [row.uid] : [];
              }),
              equipment: action.equipment.length ? [...action.equipment] : [""],
              temperature: action.temperature ?? "",
              activeMinutes:
                action.active_minutes === null
                  ? ""
                  : String(action.active_minutes),
              passiveMinutes:
                action.passive_minutes === null
                  ? ""
                  : String(action.passive_minutes),
            }
          : undefined,
      };
    }),
    ingredients,
  };
}

// ── Pure serialization ─────────────────────────────────────────────────────

function numOrNull(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Inverse of `numOrNull` for seeding edit mode: a nullable server number →
 *  the string a scalar `<Input>` holds (`null` ⇒ blank). */
function numToField(value: number | null): string {
  return value === null ? "" : String(value);
}

/** A parsed preview quantity → the string that seeds the editable cell.
 *  `null` (to taste / unparsed) → blank; otherwise a short decimal. The
 *  preview shows this same string, so the cell can't disagree with it. */
function quantityToInput(value: number | null): string {
  if (value === null) return "";
  return String(Number(value.toPrecision(6)));
}

/** "1 row" / "N rows" — shared by the paste dialog's button and caption. */
const rowCount = (n: number): string => `${n} ${n === 1 ? "row" : "rows"}`;

/** A row carries content once any cell is non-blank; fully blank rows never
 *  reach the server. */
export function ingredientHasContent(row: IngredientDraft): boolean {
  return Boolean(
    row.quantity.trim() ||
    row.unit.trim() ||
    row.item.trim() ||
    row.note.trim(),
  );
}

/** The rows that will be POSTed, in order — also the index space the server's
 *  `loc: ["body","ingredients",N,…]` errors point into. */
export function ingredientRowsToSubmit(
  state: RecipeFormState,
): IngredientDraft[] {
  return state.ingredients.filter(ingredientHasContent);
}

function toIngredientElement(row: IngredientDraft): RecipeIngredientElement {
  // An untouched pasted row goes over as the raw line (server keeps
  // `raw_text` and re-parses); anything hand-entered or edited is an object.
  if (
    row.origin === "paste" &&
    row.pristine &&
    row.serverId === null &&
    !row.choices &&
    !row.scaling
  ) {
    return row.raw;
  }

  const el: RecipeIngredientIn = { item: row.item.trim() };
  if (row.scaling || row.scalingChanged) el.scaling = row.scaling ?? null;
  if (row.serverId !== null) el.id = row.serverId;
  if (row.origin === "paste" && row.pristine) el.raw_text = row.raw;
  const q = row.quantity.trim();
  if (q) el.quantity = Number(q); // blank ⇒ omitted ⇒ to-taste (spec §10.3)
  const u = row.unit.trim();
  if (u) el.unit = u;
  const n = row.note.trim();
  if (n) el.note = n;
  if (row.choices) {
    el.optional = row.choices.optional;
    el.default_included = row.choices.defaultIncluded;
    el.default_alternative = row.choices.defaultAlternative;
    el.alternatives = row.choices.alternatives.map((alt) => ({
      id: alt.id,
      item: alt.item.trim(),
      quantity: alt.quantity.trim() ? Number(alt.quantity) : null,
      unit: alt.unit.trim() || null,
    }));
  }
  return el;
}

/** Draft → `RecipeCreate`. Hand-entered / edited rows serialize as object
 *  elements; untouched pasted rows as bare strings (`toIngredientElement`). */
export function buildRecipeCreate(state: RecipeFormState): RecipeUpdate {
  return {
    ...(state.revision ? { expected_updated_at: state.revision } : {}),
    ...(state.components !== undefined
      ? {
          yield_quantity: numOrNull(state.yieldQuantity ?? ""),
          yield_unit: state.yieldUnit?.trim() || null,
          components: state.components,
        }
      : {}),
    title: state.title.trim(),
    notes: state.notes,
    cuisine: state.cuisine.trim() || null,
    source_url: state.sourceUrl.trim() || null,
    prep_time: numOrNull(state.prepTime),
    cook_time: numOrNull(state.cookTime),
    servings: numOrNull(state.servings),
    tags: state.tags,
    steps: state.steps
      .filter((s) => s.text.trim())
      .map((s): string | RecipeStepIn => {
        const text = s.text.trim();
        if (s.action) {
          const action = s.action;
          return {
            ...(s.serverId === null ? {} : { id: s.serverId }),
            text,
            action: {
              mentions: (action.mentions ?? []).map((m) => ({
                source: m.source,
                source_position:
                  m.source === "ingredient"
                    ? ingredientRowsToSubmit(state).findIndex(
                        (r) => r.uid === m.uid,
                      )
                    : state.steps
                        .filter((step) => step.text.trim())
                        .findIndex((step) => step.uid === m.uid),
                start: m.start - (s.text.length - s.text.trimStart().length),
                end: m.end - (s.text.length - s.text.trimStart().length),
              })),
              output_quantity: numOrNull(action.outputQuantity ?? ""),
              output_unit: action.outputUnit?.trim() || null,
              allocations: (action.allocations ?? [])
                .filter((a) =>
                  a.source === "ingredient"
                    ? action.ingredientUids.includes(a.uid)
                    : action.inputStepUids.includes(a.uid),
                )
                .map((a) => ({
                  source: a.source,
                  source_position:
                    a.source === "ingredient"
                      ? ingredientRowsToSubmit(state).findIndex(
                          (row) => row.uid === a.uid,
                        )
                      : state.steps
                          .filter((step) => step.text.trim())
                          .findIndex((step) => step.uid === a.uid),
                  mode: a.mode,
                  amount:
                    a.mode === "amount" || a.mode === "proportion"
                      ? numOrNull(a.amount)
                      : null,
                  unit: a.mode === "amount" ? a.unit.trim() || null : null,
                })),
              scaling: action.scaling ?? null,
              label: action.label.trim(),
              repair_needs: action.repairNeeds ?? [],
              output_name: action.outputName.trim() || null,
              input_step_positions: action.inputStepUids.map((uid) =>
                state.steps
                  .filter((step) => step.text.trim())
                  .findIndex((step) => step.uid === uid),
              ),
              prerequisite_step_positions: action.prerequisiteUids.map((uid) =>
                state.steps
                  .filter((step) => step.text.trim())
                  .findIndex((step) => step.uid === uid),
              ),
              ingredient_positions: action.ingredientUids.map((uid) =>
                ingredientRowsToSubmit(state).findIndex(
                  (row) => row.uid === uid,
                ),
              ),
              equipment: action.equipment.filter((tool) => tool !== ""),
              temperature: action.temperature.trim() || null,
              active_minutes: numOrNull(action.activeMinutes),
              passive_minutes: numOrNull(action.passiveMinutes),
            },
          };
        }
        if (s.action === null) {
          return {
            ...(s.serverId === null ? {} : { id: s.serverId }),
            text,
            action: null,
          };
        }
        return s.serverId === null ? text : { id: s.serverId, text };
      }),
    ingredients: ingredientRowsToSubmit(state).map(toIngredientElement),
  };
}

/** `source_url` is stored verbatim (R-14); this only decides whether to offer
 *  an "open link" affordance. */
export function asOpenableUrl(raw: string): string | null {
  const t = raw.trim();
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

// ── Small array helpers (reorder / remove, keyed by uid) ───────────────────

function move<T>(list: T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return list;
  const copy = [...list];
  [copy[index], copy[target]] = [copy[target], copy[index]];
  return copy;
}

// ── Shared editor ────────────────────────────────────────────────────────
// One form body for create and edit. The wrapper owns the mutation and the
// success/error routing (spec §10.3); the editor owns the draft, the client
// guards, and the server-error → row/field mapping.

interface ClientErrors {
  title?: string;
  /** keyed by ingredient row uid */
  rows: Record<string, string>;
  alternatives?: Record<
    string,
    Record<number, Partial<Record<"item" | "quantity" | "unit", string>>>
  >;
  steps?: Record<string, Record<string, string>>;
}

interface RecipeEditorProps {
  heading: string;
  submitLabel: string;
  /** where "Cancel" goes back to (list for create, the recipe for edit) */
  cancelHref: string;
  /** seed draft — captured once on mount (`key` the editor to reseed) */
  initialState: RecipeFormState;
  pending: boolean;
  /** the last save's rejection, for `useFormErrors` */
  saveError: unknown;
  onReload?: () => void;
  onSave: (body: RecipeCreate) => void;
}

function RecipeEditor({
  heading,
  submitLabel,
  cancelHref,
  initialState,
  pending,
  saveError,
  onReload,
  onSave,
}: RecipeEditorProps) {
  const [state, setState] = useState<RecipeFormState>(() => initialState);
  const [tagDraft, setTagDraft] = useState("");
  const [clientErrors, setClientErrors] = useState<ClientErrors>({ rows: {} });

  // submitted row order at the moment of the last save — maps a server
  // `ingredients[N]` error back to the row that produced it.
  const submittedUidsRef = useRef<string[]>([]);
  const submittedStepUidsRef = useRef<string[]>([]);
  const [pendingRemoval, setPendingRemoval] = useState<Removal | null>(null);
  const [replacement, setReplacement] = useState("");

  function stepErrors(uid: string): Record<string, string> {
    const index = submittedStepUidsRef.current.indexOf(uid);
    if (index < 0) return {};
    const prefix = `steps.${index}.`;
    return Object.fromEntries(
      Object.entries(fieldErrors)
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [
          key.slice(prefix.length).replace(/^action\./, ""),
          value,
        ]),
    );
  }

  const { fieldErrors, formError } = useFormErrors(saveError);

  function displayedStepErrors(uid: string): Record<string, string> {
    return { ...clientErrors.steps?.[uid], ...stepErrors(uid) };
  }

  const patch = (next: Partial<RecipeFormState>) =>
    setState((s) => ({ ...s, ...next }));

  // ── field-error lookup (server issues win; client guards fill the gap) ──
  const titleError = fieldErrors["title"] ?? clientErrors.title;

  function rowError(rowUid: string, field: keyof RecipeIngredientIn) {
    const idx = submittedUidsRef.current.indexOf(rowUid);
    const serverKey = idx >= 0 ? `ingredients.${idx}.${field}` : null;
    if (serverKey && fieldErrors[serverKey]) return fieldErrors[serverKey];
    if (field === "item") return clientErrors.rows[rowUid];
    return undefined;
  }

  function scalingError(rowUid: string) {
    const index = submittedUidsRef.current.indexOf(rowUid);
    const prefix = `ingredients.${index}.scaling`;
    return Object.entries(fieldErrors).find(
      ([key]) => index >= 0 && key.startsWith(prefix),
    )?.[1];
  }

  function alternativeError(
    rowUid: string,
    index: number,
    field: "item" | "quantity" | "unit",
  ) {
    const submittedIndex = submittedUidsRef.current.indexOf(rowUid);
    return (
      (submittedIndex >= 0
        ? fieldErrors[
            `ingredients.${submittedIndex}.alternatives.${index}.${field}`
          ]
        : undefined) ?? clientErrors.alternatives?.[rowUid]?.[index]?.[field]
    );
  }

  // ── ingredient rows ──
  // Any cell edit un-pristines the row: an edited paste row now serializes as
  // an object, not the raw string (spec §10.3).
  const setRow = (rowUid: string, next: Partial<IngredientDraft>) =>
    setState((s) => ({
      ...s,
      ingredients: s.ingredients.map((r) =>
        r.uid === rowUid ? { ...r, ...next, pristine: false } : r,
      ),
      steps: !next.item?.trim()
        ? s.steps
        : s.steps.map((step) =>
            renameStepMentions(step, "ingredient", rowUid, next.item!.trim()),
          ),
    }));
  const addRow = () =>
    patch({ ingredients: [...state.ingredients, blankIngredient()] });
  const removeRow = (rowUid: string) => {
    if (
      state.steps.some((step) => step.action?.ingredientUids.includes(rowUid))
    ) {
      setReplacement("");
      setPendingRemoval({ kind: "ingredient", uid: rowUid });
      return;
    }
    setState((s) => {
      const kept = s.ingredients.filter((r) => r.uid !== rowUid);
      return {
        ...s,
        ingredients: kept.length ? kept : [blankIngredient()],
        steps: s.steps.map((step) =>
          step.action
            ? {
                ...step,
                action: {
                  ...step.action,
                  ingredientUids: step.action.ingredientUids.filter(
                    (id) => id !== rowUid,
                  ),
                },
              }
            : step,
        ),
      };
    });
    setPendingRemoval(null);
  };
  function applyRemoval(mode: "remove" | "repair" | "remap") {
    if (!pendingRemoval) return;
    const removal = pendingRemoval;
    const source =
      removal.kind === "ingredient"
        ? state.ingredients.find((r) => r.uid === removal.uid)?.item
        : state.steps.find((s) => s.uid === removal.uid)?.action?.outputName ||
          state.steps.find((s) => s.uid === removal.uid)?.text;
    const replace = (ids: string[]) => [
      ...new Set(
        ids.flatMap((id) =>
          id !== removal.uid ? [id] : mode === "remap" ? [replacement] : [],
        ),
      ),
    ];
    setState((s) => ({
      ...s,
      ingredients:
        removal.kind === "ingredient"
          ? s.ingredients.filter((r) => r.uid !== removal.uid).length
            ? s.ingredients.filter((r) => r.uid !== removal.uid)
            : [blankIngredient()]
          : s.ingredients,
      steps: s.steps
        .filter((step) => removal.kind !== "step" || step.uid !== removal.uid)
        .map((step) => {
          if (
            (removal.kind === "output" || removal.kind === "stepAction") &&
            step.uid === removal.uid
          )
            return { ...step, action: removal.actionAfter };
          if (!step.action || !affectedBy(step, removal)) return step;
          const sourceKind =
            removal.kind === "ingredient" ? "ingredient" : "result";
          const replacementName =
            sourceKind === "ingredient"
              ? s.ingredients.find((r) => r.uid === replacement)?.item.trim()
              : s.steps
                  .find((r) => r.uid === replacement)
                  ?.action?.outputName.trim();
          const renamed =
            mode === "remap" && replacementName
              ? renameStepMentions(
                  step,
                  sourceKind,
                  removal.uid,
                  replacementName,
                )
              : step;
          return {
            ...renamed,
            action: {
              ...step.action,
              mentions: (renamed.action?.mentions ?? []).flatMap((m) =>
                m.source !== sourceKind || m.uid !== removal.uid
                  ? [m]
                  : mode === "remap"
                    ? [{ ...m, uid: replacement }]
                    : [],
              ),
              ingredientUids:
                removal.kind === "ingredient"
                  ? replace(step.action.ingredientUids)
                  : step.action.ingredientUids,
              inputStepUids:
                removal.kind !== "ingredient"
                  ? replace(step.action.inputStepUids)
                  : step.action.inputStepUids,
              prerequisiteUids:
                removal.kind === "step"
                  ? replace(step.action.prerequisiteUids)
                  : step.action.prerequisiteUids,
              allocations: (step.action.allocations ?? []).flatMap(
                (allocation) => {
                  const matches =
                    allocation.uid === removal.uid &&
                    allocation.source ===
                      (removal.kind === "ingredient" ? "ingredient" : "result");
                  if (!matches) return [allocation];
                  return mode === "remap"
                    ? [{ ...allocation, uid: replacement }]
                    : [];
                },
              ),
              repairNeeds:
                mode === "repair"
                  ? [
                      ...(step.action.repairNeeds ?? []),
                      ...affectedConnections(step, removal).map(
                        (kind) =>
                          `Replace ${kind}: ${Array.from(source || "unnamed")
                            .slice(0, 240)
                            .join("")}`,
                      ),
                    ]
                  : step.action.repairNeeds,
            },
          };
        }),
    }));
    setPendingRemoval(null);
    setReplacement("");
  }
  const moveRow = (index: number, delta: number) =>
    patch({ ingredients: move(state.ingredients, index, delta) });

  // ── paste ingredients (spec §7.1, §10.3) ──
  // `parseIngredients` splits the block; `parseIngredientLine` previews the
  // per-line parse the server will do. Confirm appends the rows; each starts
  // `pristine` so an untouched one is POSTed as its raw string.
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  const pastePreview = useMemo<PastePreviewRow[]>(
    () =>
      parseIngredients(pasteText).map((raw) => {
        const line = truncateLine(raw);
        return { line, ...parseIngredientLine(line) };
      }),
    [pasteText],
  );

  const closePaste = () => {
    setPasteOpen(false);
    setPasteText("");
  };
  const confirmPaste = () => {
    if (pastePreview.length === 0) return;
    const rows = pastePreview.map(pastedIngredient);
    setState((s) => ({ ...s, ingredients: [...s.ingredients, ...rows] }));
    closePaste();
  };

  // ── steps ──
  const setStep = (
    stepUid: string,
    text: string,
    mentions: MentionDraft[],
    selected?: MentionDraft,
  ) =>
    setState((s) => ({
      ...s,
      steps: s.steps.map((st, index) => {
        if (st.uid !== stepUid) return st;
        if (!st.action && !selected) return { ...st, text };
        const action = st.action ?? {
          ...emptyAction(),
          label: `Step ${index + 1}`,
        };
        const removed = (action.mentions ?? []).filter(
          (old) =>
            !mentions.some((m) => m.source === old.source && m.uid === old.uid),
        );
        const keep = (source: MentionDraft["source"], id: string) =>
          !removed.some((m) => m.source === source && m.uid === id);
        const ingredientUids = action.ingredientUids.filter((id) =>
          keep("ingredient", id),
        );
        const inputStepUids = action.inputStepUids.filter((id) =>
          keep("result", id),
        );
        return {
          ...st,
          text,
          action: {
            ...action,
            mentions,
            ingredientUids:
              selected?.source === "ingredient"
                ? [...new Set([...ingredientUids, selected.uid])]
                : ingredientUids,
            inputStepUids:
              selected?.source === "result"
                ? [...new Set([...inputStepUids, selected.uid])]
                : inputStepUids,
            allocations: action.allocations?.filter((a) =>
              keep(a.source, a.uid),
            ),
          },
        };
      }),
    }));
  const setAction = (stepUid: string, action: ActionDraft | null) => {
    const old = state.steps.find((s) => s.uid === stepUid)?.action;
    if (
      old &&
      (action === null ||
        (old.outputName.trim() && !action.outputName.trim())) &&
      state.steps.some((step) =>
        affectedBy(step, { kind: "output", uid: stepUid }),
      )
    ) {
      setReplacement("");
      setPendingRemoval({
        kind: action === null ? "stepAction" : "output",
        uid: stepUid,
        actionAfter: action,
      });
      return;
    }
    setState((s) => ({
      ...s,
      steps: s.steps.map((step) => {
        if (step.uid === stepUid) {
          const mentions = (action?.mentions ?? []).filter((m) =>
            m.source === "ingredient"
              ? action!.ingredientUids.includes(m.uid)
              : action!.inputStepUids.includes(m.uid),
          );
          const allocations = action?.allocations?.filter((a) =>
            a.source === "ingredient"
              ? action.ingredientUids.includes(a.uid)
              : action.inputStepUids.includes(a.uid),
          );
          return {
            ...step,
            action: action ? { ...action, mentions, allocations } : null,
          };
        }
        return action &&
          old?.outputName !== action.outputName &&
          action.outputName.trim()
          ? renameStepMentions(
              step,
              "result",
              stepUid,
              action.outputName.trim(),
            )
          : step;
      }),
    }));
  };
  const addStep = () => patch({ steps: [...state.steps, blankStep()] });
  const removeStep = (stepUid: string) => {
    if (
      state.steps.some((step) =>
        affectedBy(step, { kind: "step", uid: stepUid }),
      )
    ) {
      setReplacement("");
      setPendingRemoval({ kind: "step", uid: stepUid });
    } else patch({ steps: state.steps.filter((st) => st.uid !== stepUid) });
  };
  const moveStep = (index: number, delta: number) =>
    patch({ steps: move(state.steps, index, delta) });

  // ── tags ──
  const commitTag = () => {
    const t = tagDraft.trim();
    if (t && !state.tags.includes(t)) patch({ tags: [...state.tags, t] });
    setTagDraft("");
  };
  const removeTag = (tag: string) =>
    patch({ tags: state.tags.filter((t) => t !== tag) });

  function onTagKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitTag();
    } else if (e.key === "Backspace" && !tagDraft && state.tags.length) {
      patch({ tags: state.tags.slice(0, -1) });
    }
  }

  // ── submit ──
  function validate(): ClientErrors | null {
    const errors: ClientErrors = { rows: {} };
    if (!state.title.trim()) errors.title = "Title is required.";
    for (const row of ingredientRowsToSubmit(state)) {
      if (!row.item.trim()) {
        errors.rows[row.uid] = "An ingredient row needs an item.";
      }
      row.choices?.alternatives.forEach((alt, index) => {
        const issues: Partial<Record<"item" | "quantity" | "unit", string>> =
          {};
        if (!alt.item.trim()) issues.item = "Enter an alternative item.";
        if (
          alt.quantity.trim() &&
          (!Number.isFinite(Number(alt.quantity)) || Number(alt.quantity) <= 0)
        ) {
          issues.quantity = "Enter a positive amount or leave it blank.";
        }
        if (Object.keys(issues).length)
          ((errors.alternatives ??= {})[row.uid] ??= {})[index] = issues;
      });
    }
    for (const step of state.steps) {
      if (!step.action) continue;
      const action = step.action;
      const invalidTime = (value: string) =>
        value.trim() !== "" &&
        (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(Number(value)));
      const missingInput = action.ingredientUids.some(
        (id) =>
          !ingredientRowsToSubmit(state).some(
            (row) => row.uid === id && row.item.trim(),
          ),
      );
      const issues: Record<string, string> = {};
      if (!step.text.trim()) issues.text = "Enter a full instruction.";
      if (!action.label.trim()) issues.label = "Enter a compact action label.";
      if (invalidTime(action.activeMinutes))
        issues.active_minutes = "Enter a nonnegative whole number of minutes.";
      if (invalidTime(action.passiveMinutes))
        issues.passive_minutes = "Enter a nonnegative whole number of minutes.";
      const invalidAmount = (value: string) =>
        !value.trim() || !Number.isFinite(Number(value)) || Number(value) <= 0;
      if (
        (action.outputQuantity ?? "").trim() &&
        invalidAmount(action.outputQuantity ?? "")
      )
        issues.output_quantity = "Enter a positive result amount.";
      if (
        (action.allocations ?? []).some(
          (a) =>
            (a.mode === "amount" || a.mode === "proportion") &&
            invalidAmount(a.amount),
        )
      )
        issues.allocations =
          "Enter a positive amount or proportion for each portion.";
      if (missingInput)
        issues.ingredient_ids = "Remove or repair missing ingredient links.";
      if (
        action.inputStepUids.some(
          (id) =>
            !state.steps.some(
              (s) =>
                s.uid === id && s.text.trim() && s.action?.outputName.trim(),
            ),
        )
      )
        issues.input_step_ids = "Remove or repair unavailable results.";
      if (
        action.prerequisiteUids.some(
          (id) => !state.steps.some((s) => s.uid === id && s.text.trim()),
        )
      )
        issues.prerequisite_step_ids =
          "Remove or repair unavailable prerequisites.";
      if (Object.keys(issues).length) (errors.steps ??= {})[step.uid] = issues;
    }
    return errors.title ||
      Object.keys(errors.rows).length ||
      Object.keys(errors.steps ?? {}).length ||
      Object.keys(errors.alternatives ?? {}).length
      ? errors
      : null;
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // fold a half-typed tag into the list before serializing
    const pendingTag = tagDraft.trim();
    const working =
      pendingTag && !state.tags.includes(pendingTag)
        ? { ...state, tags: [...state.tags, pendingTag] }
        : state;
    if (pendingTag) {
      setState(working);
      setTagDraft("");
    }

    const problems = validate();
    setClientErrors(problems ?? { rows: {} });
    if (problems) return;

    const rows = ingredientRowsToSubmit(working);
    submittedUidsRef.current = rows.map((r) => r.uid);
    submittedStepUidsRef.current = working.steps
      .filter((step) => step.text.trim())
      .map((step) => step.uid);
    onSave(buildRecipeCreate(working));
  }

  const openUrl = useMemo(
    () => asOpenableUrl(state.sourceUrl),
    [state.sourceUrl],
  );

  return (
    <section className={styles.page}>
      <header className={styles.head}>
        <h1>{heading}</h1>
        <Link to={cancelHref} className={styles.cancel}>
          Cancel
        </Link>
      </header>

      <form className={styles.form} onSubmit={onSubmit} noValidate>
        {formError !== null && (
          <p className={styles.banner} role="alert">
            {formError}
          </p>
        )}
        {saveError instanceof ApiError &&
          saveError.status === 409 &&
          onReload && (
            <Button variant="secondary" onClick={onReload}>
              Reload latest recipe
            </Button>
          )}

        <RecipeComponentsEditor
          recipeId={state.recipeId}
          yieldQuantity={state.yieldQuantity ?? ""}
          yieldUnit={state.yieldUnit ?? ""}
          components={state.components ?? []}
          onChange={(next) => patch(next)}
          errors={Object.entries(fieldErrors)
            .filter(
              ([key]) =>
                key.startsWith("components.") || key.startsWith("yield_"),
            )
            .map(([key, message]) => `${key}: ${message}`)}
        />

        <div className={styles.scalars}>
          <Field label="Title" error={titleError} required>
            <Input
              value={state.title}
              onChange={(e) => patch({ title: e.target.value })}
              autoFocus
            />
          </Field>
          <Field label="Cuisine" error={fieldErrors["cuisine"]}>
            <Input
              value={state.cuisine}
              onChange={(e) => patch({ cuisine: e.target.value })}
            />
          </Field>
          <Field label="Servings" error={fieldErrors["servings"]}>
            <Input
              type="number"
              min="0"
              inputMode="decimal"
              value={state.servings}
              onChange={(e) => patch({ servings: e.target.value })}
            />
          </Field>
          <Field label="Prep time (min)" error={fieldErrors["prep_time"]}>
            <Input
              type="number"
              min="0"
              inputMode="numeric"
              value={state.prepTime}
              onChange={(e) => patch({ prepTime: e.target.value })}
            />
          </Field>
          <Field label="Cook time (min)" error={fieldErrors["cook_time"]}>
            <Input
              type="number"
              min="0"
              inputMode="numeric"
              value={state.cookTime}
              onChange={(e) => patch({ cookTime: e.target.value })}
            />
          </Field>
          <Field
            label="Source URL"
            error={fieldErrors["source_url"]}
            hint={
              openUrl ? (
                <a href={openUrl} target="_blank" rel="noreferrer">
                  Open link
                </a>
              ) : undefined
            }
          >
            <Input
              value={state.sourceUrl}
              onChange={(e) => patch({ sourceUrl: e.target.value })}
              placeholder="https://…  (or any note)"
            />
          </Field>
        </div>

        <Field
          label="Tags"
          hint="Press Enter or comma to add each tag."
          error={fieldErrors["tags"]}
        >
          <div className={styles.tags}>
            {state.tags.map((tag) => (
              <span key={tag} className={styles.chip}>
                {tag}
                <button
                  type="button"
                  className={styles.chipRemove}
                  aria-label={`Remove tag ${tag}`}
                  onClick={() => removeTag(tag)}
                >
                  ×
                </button>
              </span>
            ))}
            <Input
              className={styles.tagInput}
              aria-label="Add tag"
              value={tagDraft}
              onChange={(e) => setTagDraft(e.target.value)}
              onKeyDown={onTagKeyDown}
              onBlur={commitTag}
            />
          </div>
        </Field>

        <DiagramConnections
          state={state}
          onConnect={(source, target) =>
            setState((current) => connectDiagram(current, source, target))
          }
        />

        {/* ── Steps ── */}
        <fieldset className={styles.group}>
          <legend className={styles.legend}>Steps</legend>
          {state.steps.length === 0 && (
            <p className={styles.muted}>No steps yet.</p>
          )}
          <ol className={styles.steps}>
            {state.steps.map((step, i) => {
              const errors = displayedStepErrors(step.uid);
              const otherErrors = Object.entries(errors).filter(
                ([key]) =>
                  ![
                    "text",
                    "label",
                    "ingredient_ids",
                    "ingredient_positions",
                    "equipment",
                    "temperature",
                    "active_minutes",
                    "passive_minutes",
                  ].includes(key) && !key.startsWith("equipment."),
              );
              return (
                <li key={step.uid} className={styles.stepRow}>
                  <MentionTextarea
                    step={step}
                    number={i + 1}
                    ingredients={state.ingredients}
                    steps={state.steps}
                    error={errors.text}
                    onEdit={(text, mentions) =>
                      setStep(step.uid, text, mentions)
                    }
                    onMention={(text, mentions, selected) =>
                      setStep(step.uid, text, mentions, selected)
                    }
                  />
                  {errors.text && (
                    <p
                      id={`step-error-${step.uid}`}
                      role="alert"
                      className={styles.cellError}
                    >
                      {errors.text}
                    </p>
                  )}
                  <div className={styles.rowButtons}>
                    {!step.action && (
                      <Button
                        variant="ghost"
                        aria-label={`Structure step ${i + 1}`}
                        onClick={() => setAction(step.uid, emptyAction())}
                      >
                        Add action details
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      aria-label={`Move step ${i + 1} up`}
                      disabled={i === 0}
                      onClick={() => moveStep(i, -1)}
                    >
                      ↑
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Move step ${i + 1} down`}
                      disabled={i === state.steps.length - 1}
                      onClick={() => moveStep(i, 1)}
                    >
                      ↓
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Remove step ${i + 1}`}
                      onClick={() => removeStep(step.uid)}
                    >
                      Remove
                    </Button>
                  </div>
                  {state.steps.some(
                    (other) =>
                      other.uid !== step.uid &&
                      (other.action?.inputStepUids.includes(step.uid) ||
                        other.action?.prerequisiteUids.includes(step.uid)),
                  ) && (
                    <p className={styles.muted}>
                      Used by steps{" "}
                      {state.steps
                        .flatMap((other, index) =>
                          other.uid !== step.uid &&
                          (other.action?.inputStepUids.includes(step.uid) ||
                            other.action?.prerequisiteUids.includes(step.uid))
                            ? [index + 1]
                            : [],
                        )
                        .join(", ")}
                      . Removing this step or its result requires repairing
                      those links.
                    </p>
                  )}
                  {step.action && (
                    <RecipeActionEditor
                      number={i + 1}
                      action={step.action}
                      ingredients={state.ingredients}
                      steps={state.steps}
                      stepUid={step.uid}
                      onChange={(action) => setAction(step.uid, action)}
                      onRemove={() => setAction(step.uid, null)}
                      errors={errors}
                    />
                  )}
                  {otherErrors.length > 0 && (
                    <p role="alert" className={styles.cellError}>
                      {otherErrors.map(([, message]) => message).join(" ")}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
          <Button variant="secondary" onClick={addStep}>
            Add step
          </Button>
        </fieldset>

        {/* ── Ingredients ── */}
        <fieldset className={styles.group}>
          <legend className={styles.legend}>Ingredients</legend>
          <p className={styles.muted}>
            Leave the quantity blank for “to taste”.
          </p>
          <div className={styles.tableScroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Quantity</th>
                  <th scope="col">Unit</th>
                  <th scope="col">Item</th>
                  <th scope="col">Note</th>
                  <th scope="col">
                    <span className="sr-only">Row actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {state.ingredients.map((row, i) => {
                  const itemErr = rowError(row.uid, "item");
                  const errId = itemErr ? `${row.uid}-item-error` : undefined;
                  return (
                    <tr key={row.uid}>
                      <td>
                        <Input
                          aria-label={`Quantity for ingredient ${i + 1}`}
                          inputMode="decimal"
                          value={row.quantity}
                          onChange={(e) =>
                            setRow(row.uid, { quantity: e.target.value })
                          }
                        />
                      </td>
                      <td>
                        <Input
                          aria-label={`Unit for ingredient ${i + 1}`}
                          value={row.unit}
                          onChange={(e) =>
                            setRow(row.uid, { unit: e.target.value })
                          }
                        />
                      </td>
                      <td>
                        <Input
                          aria-label={`Item for ingredient ${i + 1}`}
                          aria-invalid={itemErr ? true : undefined}
                          aria-describedby={errId}
                          value={row.item}
                          onChange={(e) =>
                            setRow(row.uid, { item: e.target.value })
                          }
                        />
                        {itemErr && (
                          <span
                            id={errId}
                            className={styles.cellError}
                            role="alert"
                          >
                            {itemErr}
                          </span>
                        )}
                      </td>
                      <td>
                        <Input
                          aria-label={`Note for ingredient ${i + 1}`}
                          value={row.note}
                          onChange={(e) =>
                            setRow(row.uid, { note: e.target.value })
                          }
                        />
                      </td>
                      <td className={styles.rowButtons}>
                        <Button
                          variant="ghost"
                          aria-label={`Move ingredient ${i + 1} up`}
                          disabled={i === 0}
                          onClick={() => moveRow(i, -1)}
                        >
                          ↑
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label={`Move ingredient ${i + 1} down`}
                          disabled={i === state.ingredients.length - 1}
                          onClick={() => moveRow(i, 1)}
                        >
                          ↓
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label={`Remove ingredient ${i + 1}`}
                          onClick={() => removeRow(row.uid)}
                        >
                          Remove
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {state.ingredients.map((row, i) => {
            const choices = row.choices ?? {
              optional: false,
              defaultIncluded: true,
              defaultAlternative: null,
              alternatives: [],
            };
            const updateChoices = (next: typeof choices) =>
              setState((current) => ({
                ...current,
                ingredients: current.ingredients.map((entry) =>
                  entry.uid === row.uid ? { ...entry, choices: next } : entry,
                ),
              }));
            return (
              <details key={row.uid}>
                <summary>
                  Options for ingredient {i + 1}
                  {row.item ? ` · ${row.item}` : ""}
                </summary>
                <ScalingEditor
                  label={`Scaling for ingredient ${i + 1}`}
                  error={scalingError(row.uid)}
                  value={row.scaling}
                  onChange={(scaling) =>
                    setRow(row.uid, { scaling, scalingChanged: true })
                  }
                />
                <label>
                  <input
                    type="checkbox"
                    checked={choices.optional}
                    onChange={(e) =>
                      updateChoices({
                        ...choices,
                        optional: e.target.checked,
                        defaultIncluded: true,
                      })
                    }
                  />
                  Optional ingredient
                </label>
                {choices.optional && (
                  <label>
                    <input
                      type="checkbox"
                      checked={choices.defaultIncluded}
                      onChange={(e) =>
                        updateChoices({
                          ...choices,
                          defaultIncluded: e.target.checked,
                        })
                      }
                    />
                    Include by default
                  </label>
                )}
                {choices.alternatives.length > 0 && (
                  <Field label={`Default input for ingredient ${i + 1}`}>
                    <select
                      value={choices.defaultAlternative ?? "original"}
                      onChange={(e) =>
                        updateChoices({
                          ...choices,
                          defaultAlternative:
                            e.target.value === "original"
                              ? null
                              : e.target.value,
                        })
                      }
                    >
                      <option value="original">Original</option>
                      {choices.alternatives.map((alt, j) => (
                        <option key={alt.id} value={alt.id}>
                          {alt.item || `Alternative ${j + 1}`}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {choices.alternatives.map((alt, j) => {
                  const update = (patch: Partial<typeof alt>) =>
                    updateChoices({
                      ...choices,
                      alternatives: choices.alternatives.map((a, k) =>
                        k === j ? { ...a, ...patch } : a,
                      ),
                    });
                  return (
                    <div key={j} className={styles.scalars}>
                      <Field
                        label={`Alternative ${j + 1} item for ingredient ${i + 1}`}
                        error={alternativeError(row.uid, j, "item")}
                      >
                        <Input
                          value={alt.item}
                          onChange={(e) => update({ item: e.target.value })}
                        />
                      </Field>
                      <Field
                        label={`Alternative ${j + 1} amount for ingredient ${i + 1}`}
                        error={alternativeError(row.uid, j, "quantity")}
                      >
                        <Input
                          inputMode="decimal"
                          value={alt.quantity}
                          onChange={(e) => update({ quantity: e.target.value })}
                        />
                      </Field>
                      <Field
                        label={`Alternative ${j + 1} unit for ingredient ${i + 1}`}
                        error={alternativeError(row.uid, j, "unit")}
                      >
                        <Input
                          value={alt.unit}
                          onChange={(e) => update({ unit: e.target.value })}
                        />
                      </Field>
                      <Button
                        variant="secondary"
                        onClick={() =>
                          updateChoices({
                            ...choices,
                            defaultAlternative:
                              choices.defaultAlternative === alt.id
                                ? null
                                : choices.defaultAlternative,
                            alternatives: choices.alternatives.filter(
                              (_, k) => k !== j,
                            ),
                          })
                        }
                      >
                        Remove alternative
                      </Button>
                    </div>
                  );
                })}
                <Button
                  variant="secondary"
                  onClick={() =>
                    updateChoices({
                      ...choices,
                      alternatives: [
                        ...choices.alternatives,
                        {
                          id: Array.from({ length: 32 }, () =>
                            Math.floor(Math.random() * 16).toString(16),
                          ).join(""),
                          item: "",
                          quantity: "",
                          unit: "",
                        },
                      ],
                    })
                  }
                >
                  Add alternative
                </Button>
              </details>
            );
          })}
          <div className={styles.rowButtons}>
            <Button variant="secondary" onClick={addRow}>
              Add ingredient
            </Button>
            <Button variant="secondary" onClick={() => setPasteOpen(true)}>
              Paste ingredients
            </Button>
          </div>
        </fieldset>

        <Dialog
          open={pendingRemoval !== null}
          onClose={() => setPendingRemoval(null)}
          title={
            pendingRemoval?.kind === "ingredient"
              ? "Remove linked ingredient?"
              : "Remove linked step or result?"
          }
          footer={
            <>
              <Button variant="ghost" onClick={() => setPendingRemoval(null)}>
                Cancel removal
              </Button>
              <Button variant="danger" onClick={() => applyRemoval("remove")}>
                {pendingRemoval?.kind === "ingredient"
                  ? "Remove ingredient and links"
                  : "Remove affected links"}
              </Button>
              <Button
                variant="secondary"
                onClick={() => applyRemoval("repair")}
              >
                Remove and mark for repair
              </Button>
              <Button
                variant="secondary"
                disabled={!replacement}
                onClick={() => applyRemoval("remap")}
              >
                Remap affected links
              </Button>
            </>
          }
        >
          <p>
            These steps use the selected{" "}
            {pendingRemoval?.kind === "ingredient"
              ? "ingredient"
              : "step or result"}
            . Choose how to handle their links.
          </p>
          <ul>
            {state.steps.map(
              (step, index) =>
                pendingRemoval &&
                affectedBy(step, pendingRemoval) && (
                  <li key={step.uid}>
                    Step {index + 1} — {step.text || step.action?.label} (
                    {affectedConnections(step, pendingRemoval).join(", ")})
                  </li>
                ),
            )}
          </ul>
          <label>
            Replacement for affected links
            <select
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
            >
              <option value="">Choose a replacement</option>
              {pendingRemoval?.kind === "ingredient"
                ? state.ingredients
                    .filter(
                      (r) =>
                        r.uid !== pendingRemoval.uid &&
                        r.item.trim() &&
                        state.steps.every(
                          (step) =>
                            !affectedBy(step, pendingRemoval) ||
                            !step.action?.ingredientUids.includes(r.uid),
                        ),
                    )
                    .map((r) => (
                      <option key={r.uid} value={r.uid}>
                        {r.item} (ingredient {state.ingredients.indexOf(r) + 1})
                      </option>
                    ))
                : state.steps
                    .filter(
                      (candidate, index) =>
                        candidate.uid !== pendingRemoval?.uid &&
                        candidate.text.trim() &&
                        state.steps.every(
                          (consumer, consumerIndex) =>
                            !pendingRemoval ||
                            !affectedBy(consumer, pendingRemoval) ||
                            (index < consumerIndex &&
                              (!consumer.action?.inputStepUids.includes(
                                pendingRemoval.uid,
                              ) ||
                                (!!candidate.action?.outputName.trim() &&
                                  !consumer.action.inputStepUids.includes(
                                    candidate.uid,
                                  )))),
                        ),
                    )
                    .map((step) => (
                      <option key={step.uid} value={step.uid}>
                        Step {state.steps.indexOf(step) + 1} —{" "}
                        {step.action?.outputName || step.text}
                      </option>
                    ))}
            </select>
          </label>
        </Dialog>
        <Dialog
          open={pasteOpen}
          onClose={closePaste}
          title="Paste ingredients"
          footer={
            <>
              <Button variant="ghost" onClick={closePaste}>
                Cancel
              </Button>
              <Button
                onClick={confirmPaste}
                disabled={pastePreview.length === 0}
              >
                Add {rowCount(pastePreview.length)}
              </Button>
            </>
          }
        >
          <Field
            label="Ingredient lines"
            hint="One ingredient per line. Blank lines, bullets, and “For the sauce:” headers are dropped."
          >
            <Textarea
              rows={8}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={"2 tbsp olive oil\n1 onion, diced\nsalt to taste"}
            />
          </Field>

          {pasteText.trim() !== "" &&
            (pastePreview.length === 0 ? (
              <p className={styles.muted}>
                Nothing to add — every line was blank or a section header.
              </p>
            ) : (
              <div className={styles.tableScroll}>
                <table className={styles.table}>
                  <caption className={styles.previewCaption}>
                    Preview — {rowCount(pastePreview.length)} will be appended.
                    Fix any misparse in the table after.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Quantity</th>
                      <th scope="col">Unit</th>
                      <th scope="col">Item</th>
                      <th scope="col">Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pastePreview.map((p, i) => (
                      <tr key={i}>
                        <td>{quantityToInput(p.quantity) || "—"}</td>
                        <td>{p.unit || "—"}</td>
                        <td>{p.item}</td>
                        <td>{p.note || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
        </Dialog>

        <Field label="Notes" error={fieldErrors["notes"]}>
          <Textarea
            rows={3}
            value={state.notes}
            onChange={(e) => patch({ notes: e.target.value })}
          />
        </Field>

        <div className={styles.actions}>
          <Button type="submit" loading={pending}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </section>
  );
}

// ── Save wiring shared by both modes ─────────────────────────────────────

/** The `useMutation` success/error half both forms share: prime the
 *  single-recipe cache with the server's response — the PUT/POST returns the
 *  canonical `RecipeRead`, so writing it straight into `extraKey` (rather than
 *  invalidating and racing an in-flight GET) means re-opening the edit route
 *  reseeds from the post-save state and can't resurrect removed rows. Then
 *  invalidate the list, go to the saved recipe, and toast anything that isn't
 *  an inline form error (§6). */
function useRecipeRedirect(extraKey?: QueryKey) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  return {
    onSuccess: (recipe: RecipeRead) => {
      if (extraKey) queryClient.setQueryData(extraKey, recipe);
      void queryClient.invalidateQueries({ queryKey: ["recipes"] });
      navigate(`/recipes/${recipe.id}`);
    },
    onError: (error: unknown) => {
      if (!hasInlineFormError(error)) {
        toast.show(GENERIC_ERROR_MESSAGE, { variant: "error" });
      }
    },
  };
}

// ── Create ───────────────────────────────────────────────────────────────

function CreateForm() {
  const mutation = useMutation({
    mutationFn: (body: RecipeCreate) => recipesApi.create(body),
    ...useRecipeRedirect(),
  });

  return (
    <RecipeEditor
      heading="New recipe"
      submitLabel="Save recipe"
      cancelHref="/"
      initialState={emptyState()}
      pending={mutation.isPending}
      saveError={mutation.error}
      onSave={(body) => mutation.mutate(body)}
    />
  );
}

// ── Edit / PUT full-replace (spec §10.3) ─────────────────────────────────

function EditForm() {
  const { id: idParam } = useParams();
  const id = Number(idParam);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [confirmReload, setConfirmReload] = useState(false);

  const query = useQuery({
    queryKey: ["recipe", id],
    queryFn: () => recipesApi.get(id),
  });

  const mutation = useMutation({
    mutationFn: (body: RecipeUpdate) => recipesApi.update(id, body),
    ...useRecipeRedirect(["recipe", id]),
  });

  // `recipeToState` mints uids, so keep it out of the render path once seeded.
  const initialState = useMemo(
    () => (query.data ? recipeToState(query.data) : null),
    [query.data],
  );

  if (query.status === "pending") {
    return (
      <section className={styles.page}>
        <p role="status">Loading recipe…</p>
      </section>
    );
  }

  if (query.status === "error" && !query.data) {
    const notFound =
      query.error instanceof ApiError && query.error.status === 404;
    return (
      <section className={styles.page}>
        <div className={styles.banner} role="alert">
          {notFound ? (
            <p>
              That recipe doesn’t exist. <Link to="/">Back to recipes</Link>
            </p>
          ) : (
            <p>
              {query.error instanceof Error
                ? query.error.message
                : "Could not load this recipe."}{" "}
              <Button variant="secondary" onClick={() => query.refetch()}>
                Retry
              </Button>
            </p>
          )}
        </div>
      </section>
    );
  }

  // `success` with no `data` is unreachable — this only narrows the type.
  if (!initialState) return null;

  return (
    <>
      <RecipeEditor
        key={`${id}-${reloadVersion}`}
        heading="Edit recipe"
        submitLabel="Save changes"
        cancelHref={`/recipes/${id}`}
        initialState={initialState}
        pending={mutation.isPending}
        saveError={mutation.error}
        onReload={() => setConfirmReload(true)}
        onSave={(body) =>
          mutation.mutate({ ...body, identity_mode: "explicit" })
        }
      />
      <Dialog
        open={confirmReload}
        onClose={() => setConfirmReload(false)}
        title="Reload latest recipe?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmReload(false)}>
              Keep editing
            </Button>
            <Button
              variant="secondary"
              onClick={async () => {
                const result = await query.refetch();
                if (result.isSuccess) {
                  mutation.reset();
                  setReloadVersion((v) => v + 1);
                  setConfirmReload(false);
                }
              }}
            >
              Discard edits and reload
            </Button>
          </>
        }
      >
        <p>Your unsaved edits will be discarded.</p>
        {query.isError && (
          <p role="alert">
            Could not reload the recipe. Your edits are still available.
          </p>
        )}
      </Dialog>
    </>
  );
}

export default function RecipeForm({ mode }: { mode: "create" | "edit" }) {
  return mode === "edit" ? <EditForm /> : <CreateForm />;
}
