import type { Interpretation } from "./IngredientReview";
export type Group = { id: string | null; title: string };
export type Line = {
  id: string | null;
  text: string;
  group?: string | null;
  unresolved?: boolean;
  optional?: boolean;
  interpretation?: Interpretation | null;
};
export type EngineeringInput = {
  source: "ingredient" | "output";
  source_id: string;
  quantity?: string;
  remainder?: boolean;
  scale_mode?: "proportional" | "fixed" | "custom";
  custom_factor?: string;
  reference?: string;
  fraction?: string;
};
export type EngineeringAction = {
  id: string;
  step_id: string;
  label: string;
  prerequisites: string[];
  inputs: EngineeringInput[];
  outputs: Array<{
    id: string;
    label: string;
    quantity?: string;
    unit?: string;
    reference?: string;
  }>;
  equipment?: string;
  temperature?: string;
  active_minutes?: string;
  passive_minutes?: string;
  cue?: string;
  optional?: boolean;
};
export type Engineering = {
  complete: boolean;
  totals: Array<{ ingredient_id: string; quantity: string; unit: string }>;
  actions: EngineeringAction[];
};
export type Measure = { amount: string; unit: string };
export type RecipeOutput = {
  id: string;
  label: string;
  food_id?: string;
  yield?: Measure;
};
/** A use without `recipe_id` came from an import and needs relinking. */
export type ComponentUse = Measure & {
  id: string;
  label: string;
  recipe_id?: string;
  revision_id?: string;
  output_id?: string;
  action_id?: string;
};
export type Document = {
  engineering?: Engineering | null;
  outputs?: RecipeOutput[];
  components?: ComponentUse[];
  version: 1;
  title: string;
  convention?: "us_customary" | "metric" | "uk" | null;
  ingredient_groups?: Group[];
  ingredients: Line[];
  instruction_groups?: Group[];
  steps: Line[];
};

export function groupTitle(
  doc: Document,
  field: "ingredients" | "steps",
  line: Line,
): string {
  if (!line.group) return "";
  const groupField =
    field === "ingredients" ? "ingredient_groups" : "instruction_groups";
  const match = (doc[groupField] ?? []).find((g) => g.id === line.group);
  return match?.title ?? "";
}

export function updateLineGroup(
  doc: Document,
  field: "ingredients" | "steps",
  index: number,
  rawTitle: string,
): Document {
  const groupField =
    field === "ingredients" ? "ingredient_groups" : "instruction_groups";
  const existingGroups = [...(doc[groupField] ?? [])];
  const trimmed = rawTitle.trim();
  let groupId: string | null = null;
  if (trimmed) {
    const match = existingGroups.find((g) => g.title === rawTitle);
    if (match?.id) {
      groupId = match.id;
    } else {
      groupId = `temp:${crypto.randomUUID()}`;
      existingGroups.push({ id: groupId, title: rawTitle });
    }
  }
  const updatedLines = doc[field].map((item, i) =>
    i === index ? { ...item, group: groupId } : item,
  );
  const usedIds = new Set(updatedLines.map((l) => l.group).filter(Boolean));
  const keptGroups = existingGroups.filter((g) => g.id && usedIds.has(g.id));
  return {
    ...doc,
    [groupField]: keptGroups,
    [field]: updatedLines,
  };
}

export function canonicalizeDraftGroups(doc: Document): Document {
  const result: Document = { ...doc };
  for (const [field, groupField] of [
    ["ingredients", "ingredient_groups"],
    ["steps", "instruction_groups"],
  ] as const) {
    const groups = doc[groupField] ?? [];
    if (groups.length === 0) continue;
    const byTitle = new Map<string, string>();
    const remap = new Map<string, string>();
    const deduped: Group[] = [];
    for (const group of groups) {
      if (!group.id) continue;
      const title = group.title.trim();
      if (!title) continue;
      const existing = byTitle.get(title);
      if (existing && group.id.startsWith("temp:")) {
        remap.set(group.id, existing);
      } else {
        if (!byTitle.has(title)) byTitle.set(title, group.id);
        deduped.push({ id: group.id, title });
      }
    }
    const validIds = new Set(deduped.map((g) => g.id));
    result[groupField] = deduped;
    result[field] = doc[field].map((line) => {
      if (!line.group) return line;
      const mapped = remap.get(line.group) ?? line.group;
      return { ...line, group: validIds.has(mapped) ? mapped : null };
    });
  }
  return result;
}

export function reconcileDraftWithLatest(
  draft: Document,
  latest: Document,
  base?: Document,
): Document {
  const preserve = (
    field: "ingredients" | "steps",
    groupField: "ingredient_groups" | "instruction_groups",
  ) => {
    const ids = new Set(latest[field].map((line) => line.id));
    const latestGroupIds = new Set((latest[groupField] ?? []).map((g) => g.id));
    const usedTempIds = new Set(
      draft[field]
        .map((line) => line.group)
        .filter(
          (g): g is string =>
            typeof g === "string" &&
            g.startsWith("temp:") &&
            g.slice(5).trim().length > 0,
        ),
    );
    const keptTempGroups = (draft[groupField] ?? []).filter(
      (g) =>
        g.id !== null && usedTempIds.has(g.id) && !latestGroupIds.has(g.id),
    );
    const allowedGroupIds = new Set([
      ...latestGroupIds,
      ...keptTempGroups.map((g) => g.id),
    ]);
    return {
      groups: [...(latest[groupField] ?? []), ...keptTempGroups],
      lines: draft[field].map((line) => ({
        ...line,
        ...(draft.engineering && !ids.has(line.id) && line.interpretation
          ? {
              interpretation: {
                ...line.interpretation,
                requirements: line.interpretation.requirements.map((r) => ({
                  ...r,
                  id: undefined,
                  choices: r.choices.map((c) => ({ ...c, id: undefined })),
                })),
              },
            }
          : {}),
        id: ids.has(line.id)
          ? line.id
          : draft.engineering && line.id
            ? line.id.startsWith("temp:")
              ? line.id
              : "temp:" + line.id
            : null,
        group:
          line.group && allowedGroupIds.has(line.group) ? line.group : null,
      })),
    };
  };
  const ingredients = preserve("ingredients", "ingredient_groups");
  const steps = preserve("steps", "instruction_groups");
  const remap = new Map<string, string>();
  for (const [before, after] of [
    [draft.ingredients, ingredients.lines],
    [draft.steps, steps.lines],
  ]) {
    before.forEach((line, i) => {
      if (line.id && after[i].id) remap.set(line.id, after[i].id!);
    });
  }
  const graph = draft.engineering;
  // A food the draft never changed follows the latest revision, so saving chooses nothing.
  const outputs = draft.outputs?.map((output) => {
    const before = base?.outputs?.find((o) => o.id === output.id);
    const now = latest.outputs?.find((o) => o.id === output.id);
    if (!before || !now || output.food_id !== before.food_id) return output;
    const { food_id: _stale, ...rest } = output;
    return now.food_id ? { ...rest, food_id: now.food_id } : rest;
  });
  // An identity the latest revision does not hold must be offered as a new one.
  const identities = <T extends { id: string }>(
    entries: T[],
    saved: T[] | undefined,
  ) =>
    entries.map((entry) =>
      entry.id.startsWith("temp:") || saved?.some((s) => s.id === entry.id)
        ? entry
        : { ...entry, id: "temp:" + entry.id },
    );
  return canonicalizeDraftGroups({
    ...draft,
    ...(outputs ? { outputs: identities(outputs, latest.outputs) } : {}),
    ...(draft.components
      ? { components: identities(draft.components, latest.components) }
      : {}),
    ...(graph
      ? {
          engineering: {
            ...graph,
            totals: graph.totals.map((t) => ({
              ...t,
              ingredient_id: remap.get(t.ingredient_id) ?? t.ingredient_id,
            })),
            actions: graph.actions.map((a) => ({
              ...a,
              step_id: remap.get(a.step_id) ?? a.step_id,
              inputs: a.inputs.map((i) =>
                i.source === "ingredient"
                  ? { ...i, source_id: remap.get(i.source_id) ?? i.source_id }
                  : i,
              ),
            })),
          },
        }
      : {}),
    ingredient_groups: ingredients.groups,
    instruction_groups: steps.groups,
    ingredients: ingredients.lines,
    steps: steps.lines,
  });
}
/** Gives a draft's new outputs and uses the identities an earlier send of it was saved under. */
export function adoptIdentities(
  draft: Document,
  sent: Document,
  saved: Document,
): Document {
  const adopt = <T extends { id: string }>(
    entries: T[],
    asked: T[] = [],
    stored: T[] = [],
  ) => {
    const names = new Map(asked.map((entry, i) => [entry.id, stored[i]?.id]));
    return entries.map((entry) => ({
      ...entry,
      id: names.get(entry.id) ?? entry.id,
    }));
  };
  return {
    ...draft,
    ...(draft.outputs
      ? { outputs: adopt(draft.outputs, sent.outputs, saved.outputs) }
      : {}),
    ...(draft.components
      ? {
          components: adopt(
            draft.components,
            sent.components,
            saved.components,
          ),
        }
      : {}),
  };
}

export type Recipe = {
  id: string;
  revision_id: string;
  source_import_id?: string;
  source_image_id?: string;
  archived?: boolean;
  source_revision_id?: string;
  number: number;
  document: Document;
};

/** A recipe as `GET /recipes` lists it. */
export type RecipeSummary = {
  id: string;
  revision_id: string;
  number: number;
  title: string;
  outputs: RecipeOutput[];
  archived: boolean;
  source_revision_id: string | null;
  family_id: string;
  family_title: string;
};

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

/** The sign-in changed while a call was in flight, so its outcome belongs to nobody on screen. */
export class SessionChangedError extends Error {
  constructor() {
    super("Your sign-in changed. Try again.");
  }
}

/**
 * Call the API as the current session. If the session changes before the response
 * is read, this throws `SessionChangedError` in place of any result or failure, so
 * a late 401 cannot sign out the next person.
 */
export async function sessionFetch(
  path: string,
  init: Omit<RequestInit, "headers"> & {
    headers?: Record<string, string>;
  } = {},
  read = (response: Response) => response.json(),
) {
  const token = sessionStorage.getItem("platform-token");
  const requireSameSession = () => {
    if (token !== sessionStorage.getItem("platform-token"))
      throw new SessionChangedError();
  };
  try {
    const response = await fetch("/api" + path, {
      ...init,
      headers: {
        ...init.headers,
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
    });
    const data = await read(response);
    requireSameSession();
    return { response, data };
  } catch (e) {
    requireSameSession();
    throw e;
  }
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  code?: string,
): Promise<T> {
  const { response, data } = await sessionFetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(code ? { "X-Registration-Code": code } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw refusal(response, data);
  return data as T;
}

/** A stored image. `<img src>` cannot send the session token. */
export async function requestImage(path: string): Promise<Blob> {
  const { response, data } = await sessionFetch(path, {}, (response) =>
    response.ok ? response.blob() : response.json(),
  );
  if (!response.ok) throw refusal(response, data);
  return data as Blob;
}

export function refusal(response: Response, data: { detail?: unknown }) {
  const detail = data.detail as string | { message?: unknown } | undefined;
  const message = typeof detail === "string" ? detail : detail?.message;
  return new RequestError(
    typeof message === "string" ? message : "Request failed",
    response.status,
    detail,
  );
}

/** A header holds Latin characters only, so an address such as https://example.com/寿司 is sent encoded. */
export function originHeader(origin: string): Record<string, string> {
  if (!origin.trim()) return {};
  try {
    return { "X-Source-Origin": new URL(origin.trim()).href };
  } catch {
    throw new Error(
      "Enter the full web address, such as https://example.com/recipe.",
    );
  }
}

/** The latest background job of a record, in the shape every reply shares. */
export type Job = {
  job_id: string;
  state:
    | "queued"
    | "sending"
    | "submitted"
    | "uncertain"
    | "needs_attention"
    | "complete"
    | "failed"
    | "cancelled"
    | "superseded";
  /** False while it moves on by itself, so the screen should ask again. */
  done: boolean;
  cancelling: boolean;
  problem: string | null;
  reason: string | null;
};
