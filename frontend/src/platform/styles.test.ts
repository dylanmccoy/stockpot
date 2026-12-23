import { expect, it } from "vitest";

const read = (files: Record<string, unknown>) =>
  Object.entries(files as Record<string, string>).map(
    ([path, text]) => [path.replace(/^\.\/|\.\w+$/g, ""), text] as const,
  );
const sheets = read(
  import.meta.glob("./*.css", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);
const components = read(
  import.meta.glob(["./*.tsx", "!./*.test.tsx"], {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);

/** The classes that the rules of a stylesheet name. */
function styled(css: string) {
  const rules = css.replace(/\/\*[^]*?\*\//g, "").match(/[^{}]+(?=\{)/g) ?? [];
  return rules
    .filter((rule) => !rule.trim().startsWith("@"))
    .flatMap((rule) => rule.match(/\.[a-z][\w-]*/gi) ?? [])
    .map((name) => name.slice(1));
}

/** The classes in each `className`, including the strings inside an expression. */
function used(tsx: string) {
  return tsx
    .split("className=")
    .slice(1)
    .flatMap((rest) => {
      let end = rest.indexOf('"', 1) + 1;
      if (rest.startsWith("{"))
        for (let depth = (end = 1); depth && end < rest.length; end++)
          depth += rest[end] === "{" ? 1 : rest[end] === "}" ? -1 : 0;
      const strings = rest.slice(0, end).match(/"[^"]*"|`[^`]*`/g) ?? [];
      return strings.flatMap((text) => text.match(/[a-z][\w-]*/gi) ?? []);
    });
}

/** `Component class` for each class that only the stylesheets of other components name. */
function borrowed(css: typeof sheets, tsx: typeof components) {
  const owners = new Map<string, Set<string>>();
  for (const [sheet, text] of css)
    for (const name of styled(text))
      owners.set(name, (owners.get(name) ?? new Set()).add(sheet));
  return tsx.flatMap(([component, text]) =>
    [...new Set(used(text))]
      .filter((name) => {
        const own = owners.get(name);
        return own && !own.has("platform") && !own.has(component);
      })
      .map((name) => `${component} ${name}`),
  );
}

it("finds a class from another component's stylesheet", () => {
  const css = [
    ["platform", ".shared { color: red }"],
    ["Panel", "/* .note */ @media print { .panel .row:hover { top: 0.5em } }"],
  ] as const;
  const tsx = [
    ["Panel", `<p className="panel row shared" />`],
    [
      "Other",
      '<p className="shared free" /><p className={a ? "row" : `panel ${{ b }.b}`} /><b title="note" />',
    ],
  ] as const;
  expect(borrowed([...css], [...tsx])).toEqual(["Other row", "Other panel"]);
});

// From before this check. Remove a line once its class moves to platform.css. Add one only for
// a print or kitchen rule about another component's part, which has to stay in its sheet.
const KNOWN = [
  "ChallengeAnswer challenge-row",
  "CookingPart cook-flag",
  "CookingPart cook-lines",
  "CookingPart plan-note",
  "EngineeringTable engineering-table-section",
  "Equipment cook-flag",
  "FoodMergeUndo food-merge",
  "FoodMergeUndo merge-effects",
  "FoodMergeUndo merge-row",
  "FoodMergeUndo merge-tag",
  "FoodMergeUndo merge-tags",
  "LocalConversionPanel local-request",
  "MealReference meal-flag",
  "MealTotals meal-flag",
  "PlanBatches component-revisions",
  "PlanBatches meal-flag",
  "RecipeFormat plan-note",
  "RecipeFormat repair-link",
  "RecipePage linked-recipes",
  "RecipePage plan-note",
  "RecipeProse as-written",
  "RecipeProse plan-note",
  "RecognitionPanel local-request",
  "TaskActions cook-flag",
  "Timeline cook-flag",
  "VerticalStages vertical-stage",
  "VerticalStages vertical-stages",
];

it("keeps shared classes in platform.css", () => {
  // Vitest can hand over a stylesheet as an empty file.
  expect(sheets.filter(([, text]) => !styled(text).length)).toEqual([]);
  expect(borrowed(sheets, components).sort()).toEqual(KNOWN);
});
