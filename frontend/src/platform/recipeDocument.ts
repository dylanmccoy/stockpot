import type {
  ComponentUse,
  Document,
  Engineering,
  Group,
  Line,
  NumberChange,
  RecipeOutput,
  Reply,
} from "./api";
import { sameValue } from "./draftMerge";

/** The fields of a recipe that can be empty, as the server wants them then. */
const NOTHING = {
  servings: null,
  total_minutes: null,
  convention: null,
  ingredient_groups: [],
  instruction_groups: [],
  engineering: null,
  outputs: [],
  components: [],
} satisfies Omit<
  Reply<"WholeDocument">,
  "version" | "title" | "ingredients" | "steps"
>;

/**
 * A document that names every field, as a save needs. One saved before a field existed leaves it out.
 * Edits start from it and empty a field without deleting it, so a draft without changes equals the saved one.
 */
export const withEveryField = (doc: Document): Document => ({
  ...NOTHING,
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

/**
 * Ingredients or steps in the order of the recipe, cut where a section begins or ends. A title stands
 * where the lines of its section begin, and once more where they go on after others. `from` counts
 * the lines before.
 */
export function sectionsOf(
  lines: Line[],
  groups: Group[] = [],
): Array<{ title: string | null; from: number; lines: Line[] }> {
  const titles = new Map(groups.map((group) => [group.id, group.title]));
  const sections: ReturnType<typeof sectionsOf> = [];
  lines.forEach((line, from) => {
    const title = (line.group && titles.get(line.group)) || null;
    const last = sections[sections.length - 1];
    if (last?.title === title) last.lines.push(line);
    else sections.push({ title, from, lines: [line] });
  });
  return sections;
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
    ...withEveryField(doc),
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

const same = (a: unknown, b: unknown) => sameValue(a ?? null, b ?? null);
const quoted = (texts: string[]) => {
  const all = [...new Set(texts)].map((text) =>
    text.length > 60 ? `“${text.slice(0, 60)}…”` : `“${text}”`,
  );
  return all.length > 3
    ? `${all.slice(0, 3).join(", ")} and ${all.length - 3} more`
    : all.join(", ");
};

/**
 * Why a finished diagram cannot stay finished on the lines of a draft. The server knows the rest,
 * such as whether an amount still fits, and refuses the save then.
 */
function misfits(graph: Engineering, draft: Document, latest: Document) {
  const missing = (field: "ingredients" | "steps", ids: string[]) =>
    ids
      .filter((id) => !draft[field].some((line) => line.id === id))
      .map((id) => latest[field].find((line) => line.id === id)?.text ?? id);
  const lacks = [
    ...missing("ingredients", ingredientsOf(graph)),
    ...missing(
      "steps",
      graph.actions.map((action) => action.step_id),
    ),
  ];
  const why = lacks.length ? [`your draft lacks ${quoted(lacks)}`] : [];
  const placeOf = (action?: Engineering["actions"][number]) =>
    draft.steps.findIndex((step) => step.id === action?.step_id);
  const disordered = graph.actions.some((action) =>
    [
      ...action.prerequisites.map((id) =>
        graph.actions.find((other) => other.id === id),
      ),
      ...action.inputs
        .filter((input) => input.source === "output")
        .map((input) =>
          graph.actions.find((other) =>
            other.outputs.some((output) => output.id === input.source_id),
          ),
        ),
    ].some((prior) => placeOf(action) >= 0 && placeOf(prior) > placeOf(action)),
  );
  if (disordered) why.push("your steps have another order");
  const unmarked = graph.actions.flatMap((action) => {
    const text = draft.steps[placeOf(action)]?.text;
    return [...action.outputs, ...action.inputs].flatMap(({ reference }) =>
      reference && text !== undefined && !text.includes(`[${reference}]`)
        ? [`[${reference}]`]
        : [],
    );
  });
  if (unmarked.length)
    why.push(`your steps no longer say ${[...new Set(unmarked)].join(", ")}`);
  return why;
}
/** The ingredient lines that a diagram names. */
const ingredientsOf = (graph: Engineering) => [
  ...graph.totals.map((total) => total.ingredient_id),
  ...graph.actions
    .flatMap((action) => action.inputs)
    .filter((input) => input.source === "ingredient")
    .map((input) => input.source_id),
];

/** The diagram that a kept draft gets, and what to know of it before. */
function keptDiagram(
  draft: Document,
  latest: Document,
  base: Document,
): [Engineering | null, string[]] {
  const mine = draft.engineering ?? null;
  const theirs = latest.engineering ?? null;
  const before = base.engineering ?? null;
  if (same(theirs, before) || same(theirs, mine)) return [mine, []];
  // Removing a line leaves the diagram unfinished, which is no change of the diagram itself.
  const left =
    !!mine && !!before?.complete && same({ ...mine, complete: true }, before);
  // The same the other way round: a line they removed comes back with the draft.
  if (
    before?.complete &&
    same(mine, before) &&
    theirs &&
    same({ ...theirs, complete: true }, before) &&
    !misfits(before, draft, base).length
  )
    return [mine, ["The diagram stays finished, as in your draft."]];
  if (!left && !same(mine, before))
    return [
      mine,
      [
        mine
          ? "Your changes to the diagram take the place of the saved diagram."
          : "The saved diagram goes, because you removed it.",
      ],
    ];
  if (!theirs) return [null, ["The diagram goes, as in the saved recipe."]];
  if (!theirs.complete)
    return [
      theirs,
      [
        "The saved diagram stays. It is unfinished, so the recipe shows as text.",
      ],
    ];
  const why = misfits(theirs, draft, latest);
  // Its lines are all there, so somebody marked it unfinished by hand.
  if (
    !why.length &&
    left &&
    !mine.complete &&
    !misfits(mine, draft, base).length
  )
    why.push("you marked it unfinished");
  if (why.length)
    return [
      { ...theirs, complete: false },
      [
        `The saved diagram stays but is unfinished then, so the recipe shows as text: ${why.join(", and ")}.`,
      ],
    ];
  const named = new Set(ingredientsOf(theirs));
  // Such as a cup, which is not the same everywhere.
  const measuresOtherwise =
    !same(draft.convention, base.convention) &&
    !same(draft.convention, latest.convention);
  const reworded = draft.ingredients.filter((line) => {
    const find = (doc: Document) =>
      doc.ingredients.find((other) => other.id === line.id);
    return (
      line.id &&
      named.has(line.id) &&
      (measuresOtherwise ||
        line.text !== find(latest)?.text ||
        !!line.unresolved !== !!find(latest)?.unresolved ||
        !same(line.interpretation, find(base)?.interpretation))
    );
  });
  return [
    theirs,
    [
      reworded.length
        ? `The saved diagram stays. If it does not fit your ${quoted(reworded.map((line) => line.text))}, Save says so and changes nothing.`
        : "The saved diagram stays.",
    ],
  ];
}

/** An identity the latest revision does not hold must be offered as a new one. */
const offered = <T extends { id: string }>(entry: T, saved: T[]): T =>
  entry.id.startsWith("temp:") || saved.some((s) => s.id === entry.id)
    ? entry
    : { ...entry, id: "temp:" + entry.id };

/**
 * The outputs or linked recipes that a kept draft gets, and what to know of them before. `parts`
 * names the values of an entry that only mean something together.
 */
function keptEntries<T extends { id: string; label: string }>(
  mine: T[],
  theirs: T[],
  before: T[],
  parts: Array<Array<keyof T>>,
  /** What to call them on the page. */
  kind: string,
): [T[], string[]] {
  const entry = (list: T[], { id }: T) => list.find((each) => each.id === id);
  const taken: string[] = [];
  const replaced: string[] = [];
  const removed: string[] = [];
  const gone: string[] = [];
  const merged = (own: T, now: T, was: T) => {
    if (same(now, was)) return own;
    let lost = false;
    const next = parts.reduce((result, keys) => {
      const part = (from: T) =>
        Object.fromEntries(keys.map((key) => [key, from[key]])) as Partial<T>;
      if (same(part(own), part(was))) return { ...result, ...part(now) };
      lost ||= !same(part(now), part(was)) && !same(part(now), part(own));
      return result;
    }, own);
    if (lost) replaced.push(now.label);
    else if (!same(next, own)) taken.push(now.label);
    return next;
  };
  const kept = [
    ...theirs.flatMap((now) => {
      const own = entry(mine, now);
      const was = entry(before, now);
      if (own) return [was ? merged(own, now, was) : own];
      if (!was) taken.push(now.label);
      else if (!same(now, was)) removed.push(now.label);
      return was ? [] : [now];
    }),
    ...mine.flatMap((own) => {
      if (entry(theirs, own)) return [];
      const was = entry(before, own);
      if (!was || !same(own, was)) return [offered(own, theirs)];
      gone.push(own.label);
      return [];
    }),
  ];
  const words = (list: string[], say: (names: string) => string) =>
    list.length ? [say(quoted(list))] : [];
  return [
    kept,
    [
      ...words(taken, (names) => `${kind} as in the saved recipe: ${names}.`),
      ...words(
        gone,
        (names) => `${kind} that go, as in the saved recipe: ${names}.`,
      ),
      ...words(
        replaced,
        (names) =>
          `${kind} where your changes take the place of the saved ones: ${names}.`,
      ),
      ...words(
        removed,
        (names) => `${kind} that go, because you removed them: ${names}.`,
      ),
    ],
  ];
}

/**
 * The diagram, outputs and linked recipes of a draft that is kept against the latest revision. What
 * the draft never changed follows the latest. Without a base nobody knows, so the draft stays whole.
 */
function keptParts(draft: Document, latest: Document, base?: Document) {
  const lists = (doc?: Document): [RecipeOutput[], ComponentUse[]] => [
    doc?.outputs ?? [],
    doc?.components ?? [],
  ];
  const [outputs, uses] = lists(draft);
  const [theirOutputs, theirUses] = lists(latest);
  if (!base)
    return {
      graph: draft.engineering ?? null,
      outputs: outputs.map((entry) => offered(entry, theirOutputs)),
      components: uses.map((entry) => offered(entry, theirUses)),
      words: [],
    };
  const [oldOutputs, oldUses] = lists(base);
  const [graph, ofGraph] = keptDiagram(draft, latest, base);
  const [keptOutputs, ofOutputs] = keptEntries(
    outputs,
    theirOutputs,
    oldOutputs,
    [["label"], ["food_id"], ["yield"]],
    "Outputs",
  );
  const [keptUses, ofUses] = keptEntries(
    uses,
    theirUses,
    oldUses,
    [
      ["label", "recipe_id", "revision_id", "output_id"],
      ["amount", "unit"],
      ["action_id"],
    ],
    "Linked recipes",
  );
  // The server refuses a finished diagram without the action that a linked recipe names.
  const loose = keptUses.filter(
    ({ action_id: id }) =>
      id &&
      graph?.complete &&
      !graph.actions.some((action) => action.id === id),
  );
  // Someone may have moved these lines to the recipe that they linked.
  const added = keptUses
    .filter((use) => ![...uses, ...oldUses].some(({ id }) => id === use.id))
    .map((use) => use.label);
  const back = (["ingredients", "steps"] as const).flatMap((field) => {
    const has = (doc: Document, id: string | null) =>
      doc[field].some((line) => line.id === id);
    return draft[field]
      .filter(({ id }) => id && has(base, id) && !has(latest, id))
      .map((line) => line.text);
  });
  return {
    graph,
    outputs: keptOutputs,
    components: keptUses.map((use) => {
      if (!loose.includes(use)) return use;
      const { action_id: _gone, ...rest } = use;
      return rest;
    }),
    words: [
      ...ofGraph,
      ...ofOutputs,
      ...ofUses,
      ...(added.length && back.length
        ? [
            `Your draft puts back ${quoted(back)}. Check that ${quoted(added)} does not bring the same.`,
          ]
        : []),
      ...(loose.length
        ? [
            `Linked recipes no longer tied to an action of the diagram: ${quoted(loose.map((use) => use.label))}.`,
          ]
        : []),
    ],
  };
}

const GROUPS = {
  ingredients: "ingredient_groups",
  steps: "instruction_groups",
} as const;

/**
 * The section of each line of a kept draft. One that the draft never changed follows the latest
 * revision. Any other stays, and comes back as a new section if the latest has none of that title.
 */
function keptSections(
  field: "ingredients" | "steps",
  draft: Document,
  latest: Document,
  base?: Document,
) {
  const theirs = latest[GROUPS[field]] ?? [];
  const find = (doc: Document | undefined, { id }: Line) =>
    id ? doc?.[field].find((line) => line.id === id) : undefined;
  const titleIn = (doc: Document, line: Line) =>
    groupTitle(doc, field, line).trim();
  /** The lines that get another section than they have in the draft. */
  const moved: string[] = [];
  /** The sections that come back, one for each title. */
  const back: Group[] = [];
  const sections = draft[field].map((line): Group | undefined => {
    const title = titleIn(draft, line);
    const was = find(base, line);
    const now = find(latest, line);
    if (base && was && now && title === titleIn(base, was)) {
      if (title !== titleIn(latest, now)) moved.push(line.text);
      return theirs.find(({ id }) => id && id === now.group);
    }
    if (!title || !line.group) return undefined;
    const alike = [...theirs, ...back].filter(
      (group) => group.title.trim() === title,
    );
    const held = alike.find(({ id }) => id === line.group) ?? alike[0];
    if (held) return held;
    const id = line.group.startsWith("temp:")
      ? line.group
      : `temp:${crypto.randomUUID()}`;
    const again = { id, title };
    back.push(again);
    return again;
  });
  const at = (group?: Group) => groups.findIndex(({ id }) => id === group?.id);
  // A section goes with its last line, as it does in the editor.
  const groups = theirs.filter(
    ({ id }) =>
      sections.some((section) => section?.id === id) ||
      !latest[field].some((line) => line.group === id),
  );
  sections.forEach((section, i) => {
    if (section && at(section) < 0)
      groups.splice(
        Math.max(-1, ...sections.slice(0, i).map(at)) + 1,
        0,
        section,
      );
  });
  return { groups, of: sections.map((section) => section?.id ?? null), moved };
}

/** What keeping a draft does to what someone else saved, apart from the lines themselves. */
export function keepingWords(
  draft: Document,
  latest: Document,
  base: Document,
): string[] {
  const moved = (["ingredients", "steps"] as const).flatMap(
    (field) => keptSections(field, draft, latest, base).moved,
  );
  return [
    ...keptParts(draft, latest, base).words,
    ...(moved.length
      ? [`Sections as in the saved recipe, for: ${quoted(moved)}.`]
      : []),
  ];
}

export function reconcileDraftWithLatest(
  draft: Document,
  latest: Document,
  base?: Document,
): Document {
  const { graph, outputs, components } = keptParts(draft, latest, base);
  const preserve = (field: "ingredients" | "steps") => {
    const ids = new Set(latest[field].map((line) => line.id));
    const { groups, of } = keptSections(field, draft, latest, base);
    return {
      groups,
      lines: draft[field].map((line, i) => ({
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
          : graph && line.id
            ? line.id.startsWith("temp:")
              ? line.id
              : "temp:" + line.id
            : null,
        group: of[i],
      })),
    };
  };
  const ingredients = preserve("ingredients");
  const steps = preserve("steps");
  const remap = new Map<string, string>();
  for (const [before, after] of [
    [draft.ingredients, ingredients.lines],
    [draft.steps, steps.lines],
  ]) {
    before.forEach((line, i) => {
      if (line.id && after[i].id) remap.set(line.id, after[i].id!);
    });
  }
  // A single value the draft never changed follows the latest revision.
  const followed = Object.fromEntries(
    (["title", "convention", "servings", "total_minutes"] as const)
      .filter(
        (field) => base && (draft[field] ?? null) === (base[field] ?? null),
      )
      .map((field) => [field, latest[field] ?? null]),
  );
  return canonicalizeDraftGroups({
    ...draft,
    ...followed,
    ...(outputs.length || draft.outputs ? { outputs } : {}),
    ...(components.length || draft.components ? { components } : {}),
    ...(graph || draft.engineering
      ? { engineering: graph && renameLines(graph, remap) }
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
