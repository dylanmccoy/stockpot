import type { Document, Engineering, Group, Line, NumberChange } from "./api";
import { sameValue } from "./draftMerge";

/** A document that names both numbers, as a save needs. One saved before they existed leaves them out. */
export const withFacts = (doc: Document): Document => ({
  servings: null,
  total_minutes: null,
  ...doc,
});

/** Both numbers in words, for reading. */
export const factsText = (doc: Document, missing = "not given") =>
  `Servings: ${doc.servings ?? missing} · Total time: ${
    doc.total_minutes ? doc.total_minutes + " min" : missing
  }`;

const NUMBERS: Record<string, [name: string, unit: string]> = {
  servings: ["Servings", ""],
  total_minutes: ["Total time", " min"],
};

/** A change of servings or total time in words, or undefined for another field. */
export function numberChangeText({ kind, field, before, after }: NumberChange) {
  if (!field || !(field in NUMBERS)) return undefined;
  const [name, unit] = NUMBERS[field];
  const values = [before, after]
    .filter((value) => value !== undefined)
    .map((value) => value + unit);
  return `${kind} ${name} ${values.join(" to ")}`;
}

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

/** Points a graph at lines that have new identities. */
function renameLines(
  graph: Engineering,
  names: Map<string, string>,
): Engineering {
  const name = (id: string) => names.get(id) ?? id;
  return {
    ...graph,
    totals: graph.totals.map((t) => ({
      ...t,
      ingredient_id: name(t.ingredient_id),
    })),
    actions: graph.actions.map((a) => ({
      ...a,
      step_id: name(a.step_id),
      inputs: a.inputs.map((i) =>
        i.source === "ingredient" ? { ...i, source_id: name(i.source_id) } : i,
      ),
    })),
  };
}

/**
 * A draft as it will be sent. A new line gets a `temp:` name, so it can be found again
 * among the lines the server saved, whatever is edited or moved meanwhile.
 */
export function prepareDraft(doc: Document): Document {
  const named = (lines: Line[]) =>
    lines.map((line) =>
      line.id ? line : { ...line, id: `temp:${crypto.randomUUID()}` },
    );
  return canonicalizeDraftGroups({
    ...withFacts(doc),
    ingredients: named(doc.ingredients),
    steps: named(doc.steps),
  });
}

/** Drops the names in a reading that the saved line does not hold, because the server refuses them. */
function keepHeldNames(
  reading: NonNullable<Line["interpretation"]>,
  saved: Line["interpretation"],
) {
  const held = new Map(
    (saved?.requirements ?? []).map((r) => [
      r.id,
      new Set(r.choices.map((c) => c.id)),
    ]),
  );
  return {
    ...reading,
    requirements: reading.requirements.map((r) => {
      const choices = held.get(r.id);
      return {
        ...r,
        id: choices ? r.id : undefined,
        choices: r.choices.map((c) =>
          choices?.has(c.id) ? c : { ...c, id: undefined },
        ),
      };
    }),
  };
}

/**
 * The reading a draft's line has beside the latest revision. One the draft never changed follows
 * the latest, so that saving chooses no food and undoes no choice.
 */
function reconciledReading(line: Line, latest?: Line, base?: Line) {
  const reading = line.interpretation ?? null;
  if (latest && base && sameValue(reading, base.interpretation ?? null))
    return latest.interpretation ?? null;
  return reading && keepHeldNames(reading, latest?.interpretation);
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
        ...(field === "ingredients"
          ? {
              interpretation: reconciledReading(
                line,
                latest[field].find((l) => l.id && l.id === line.id),
                base?.[field].find((l) => l.id && l.id === line.id),
              ),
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
  // A food the draft never changed follows the latest revision, so saving chooses nothing.
  const outputs = draft.outputs?.map((output) => {
    const before = base?.outputs?.find((o) => o.id === output.id);
    const now = latest.outputs?.find((o) => o.id === output.id);
    if (!before || !now || output.food_id !== before.food_id) return output;
    const { food_id: _stale, ...rest } = output;
    return now.food_id ? { ...rest, food_id: now.food_id } : rest;
  });
  // So does any single value the draft never changed.
  const followed = Object.fromEntries(
    (["title", "convention", "servings", "total_minutes"] as const)
      .filter(
        (field) => base && (draft[field] ?? null) === (base[field] ?? null),
      )
      .map((field) => [field, latest[field] ?? null]),
  );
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
    ...followed,
    ...(outputs ? { outputs: identities(outputs, latest.outputs) } : {}),
    ...(draft.components
      ? { components: identities(draft.components, latest.components) }
      : {}),
    ...(draft.engineering
      ? { engineering: renameLines(draft.engineering, remap) }
      : {}),
    ingredient_groups: ingredients.groups,
    instruction_groups: steps.groups,
    ingredients: ingredients.lines,
    steps: steps.lines,
  });
}
/**
 * Gives what a draft added the identities an earlier send of it was saved under.
 * The server keeps the order of every list it is sent.
 */
export function adoptIdentities(
  draft: Document,
  sent: Document,
  saved: Document,
): Document {
  const names = new Map<string, string>();
  const learn = (
    asked: Array<{ id?: string | null }> = [],
    stored: Array<{ id?: string | null }> = [],
  ) =>
    asked.forEach(({ id }, i) => {
      const given = stored[i]?.id;
      if (id && given) names.set(id, given);
    });
  learn(sent.ingredient_groups, saved.ingredient_groups);
  learn(sent.instruction_groups, saved.instruction_groups);
  learn(sent.ingredients, saved.ingredients);
  learn(sent.steps, saved.steps);
  learn(sent.outputs, saved.outputs);
  learn(sent.components, saved.components);
  const name = <T extends string | null | undefined>(id: T) =>
    ((id && names.get(id)) ?? id) as T;
  const rename = <T extends { id?: string | null }>(entries: T[]) =>
    entries.map((entry) => ({ ...entry, id: name(entry.id) }));
  const lines = (field: "ingredients" | "steps") =>
    rename(draft[field]).map((line, at) => {
      const before = sent[field].findIndex((l) => l.id === draft[field][at].id);
      const review = line.interpretation ?? null;
      const stored = saved[field][before]?.interpretation ?? null;
      // The server names the parts of a reading, and adds or drops an automatic one. Follow it while this is unchanged.
      const follows =
        before >= 0 &&
        (review || stored) &&
        sameValue(review, sent[field][before].interpretation ?? null);
      return {
        ...line,
        group: name(line.group),
        ...(follows
          ? { interpretation: stored }
          : review && before >= 0
            ? { interpretation: keepHeldNames(review, stored) }
            : {}),
      };
    });
  return {
    ...draft,
    ingredients: lines("ingredients"),
    steps: lines("steps"),
    ...(draft.ingredient_groups
      ? { ingredient_groups: rename(draft.ingredient_groups) }
      : {}),
    ...(draft.instruction_groups
      ? { instruction_groups: rename(draft.instruction_groups) }
      : {}),
    ...(draft.outputs ? { outputs: rename(draft.outputs) } : {}),
    ...(draft.components ? { components: rename(draft.components) } : {}),
    ...(draft.engineering
      ? { engineering: renameLines(draft.engineering, names) }
      : {}),
  };
}
