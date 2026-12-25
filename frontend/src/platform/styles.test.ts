import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compile } from "tailwindcss";
import { expect, it } from "vitest";
import theme from "./parts/theme.css?raw";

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
/** By the name of the file, whatever its folder, because every sheet stands beside this test. */
const components = read(
  import.meta.glob(["./**/*.tsx", "!./**/*.test.tsx"], {
    query: "?raw",
    import: "default",
    eager: true,
  }),
).map(([path, text]) => [path.replace(/^.*\//, ""), text] as const);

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
  "CookingPart cook-flag",
  "CookingPart cook-lines",
  "EngineeringTable engineering-table-section",
  "Equipment cook-flag",
  "LocalConversionPanel local-request",
  "MealReference meal-flag",
  "MealTotals meal-flag",
  "PlanBatches meal-flag",
  "RecipeDiagram repair-link",
  "RecipeProse as-written",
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

// Colors come from parts/theme.css, which has a light and a dark value for each.
const everything = {
  ...import.meta.glob(
    [
      "./**/*.{css,ts,tsx}",
      "!./**/*.{test,fixture}.*",
      "!./parts/theme.css",
      "!./apiSchema.d.ts",
    ],
    { query: "?raw", import: "default", eager: true },
  ),
  ...import.meta.glob(["../../platform.html", "../../parts.html"], {
    query: "?raw",
    import: "default",
    eager: true,
  }),
} as Record<string, string>;

const NAMED = new RegExp(
  "(?<![\\w-])(?:" +
    "aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgr[ae]y|darkgreen|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategr[ae]y|darkturquoise|darkviolet|deeppink|deepskyblue|dimgr[ae]y|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gr[ae]y|green|greenyellow|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgr[ae]y|lightgreen|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategr[ae]y|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategr[ae]y|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen|" +
    "canvas|canvastext|linktext|visitedtext|activetext|buttonface|buttontext|buttonborder|field|fieldtext|highlight|highlighttext|selecteditem|selecteditemtext|mark|marktext|graytext|accentcolor|accentcolortext" +
    ")(?![\\w(-])",
  "gi",
);
const WRITTEN =
  /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/gi;

/** The code without its comments. A string is kept whole, as it can hold the start of one. */
const uncommented = (text: string, css: boolean) =>
  text.replace(
    css
      ? /("(?:[^"\\\n]|\\.)*")|\/\*[^]*?\*\//g
      : /("(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)|\/\*[^]*?\*\/|<!--[^]*?-->|(?<!:)\/\/.*/g,
    (_, kept?: string) => kept ?? "",
  );
const strings = (code: string) => code.match(/"[^"\n]*"|`[^`]*`/g) ?? [];

/** Every color a file writes itself, instead of taking it from the theme. */
function colors(path: string, text: string) {
  const css = path.endsWith(".css");
  const code = uncommented(text, css);
  // A color's name is also a word, so it counts only where a color can stand.
  const places = css
    ? (code.replace(/"[^"]*"/g, "").match(/(?<=[\w-]\s*:)[^;{}]+(?=[;}])/g) ??
      [])
    : [
        // What a style, an attribute or an object with such a name is set to.
        ...(
          code.match(
            /\b(?:fill|stroke|\w*[cC]olor|background\w*|border\w*|outline\w*|\w*[sS]hadow)\s*[=:](?!=)[^;,}]*/g,
          ) ?? []
        ).flatMap((place) => strings(place)),
        ...(code.match(/\bstyle="[^"]*"/g) ?? []).map((style) =>
          style.replace(/[a-z-]+\s*[:=]/gi, ""),
        ),
        // A class with a value of its own, such as `border-[1px_solid_red]` or `[color:red]`.
        ...strings(code)
          .flatMap(
            (text) =>
              text.match(/(?<=\w-)\[[^\]\s]*\]|\[[\w-]+:[^\]\s]*\]/g) ?? [],
          )
          .map((value) => value.replace(/_/g, " ").replace(/^\[[\w-]+:/, "")),
      ];
  return [
    ...(code.match(WRITTEN) ?? []),
    ...places.flatMap((place) => place.match(NAMED) ?? []),
  ];
}

const counted = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([path, text]) => [path, colors(path, text).length] as const)
    .filter(([, count]) => count)
    .map(([path, count]) => `${path.replace(/^(\.{1,2}\/)+/, "")} ${count}`)
    .sort();

it("refuses a color outside the theme", () => {
  expect(
    counted({
      "./A.css":
        "/* #fff */ .red { color: RED; background: url('#a') var(--white) #ABCD } .b { border: 1px solid rgb(0 0 0 / 5%) }",
      "./B.tsx":
        '// #fff\n<p style={{ color: "white", red: 1 }} className="red bg-[#123456] text-[navy]">red</p>',
      "./C.tsx":
        '<path fill="tan" stroke="currentColor" /> /* "#abc" */ + "https://a/#add-recipe"',
      "./E.tsx":
        'const s = { color: "white" }; el.style.background = "navy"; <i fill={on ? "red" : "none"} accept="image/*" /> <b className="border-[1px_solid_red] [color:tan]" /> /* red */ "#123456"',
      "./F.tsx":
        'const field = rows[field]; useMemo(go, [field]); <p title="[mark]x" className="tint-pink">{color === "red"}</p>',
      "./parts/D.css": ".tint-pink { color: var(--color-tint-pink); top: 0 }",
      "../../x.html": '<meta content="#a8430b" />',
    }),
  ).toEqual(["A.css 3", "B.tsx 3", "C.tsx 1", "E.tsx 6", "x.html 1"]);
});

// The old screens' colors, one line per file in the order of the alphabet. A file's own ticket
// removes its line. If you change an old sheet, correct its number. Add no line.
const OLD_COLORS = [
  "ConversionTransfer.css 1",
  "CookSession.css 2",
  "CookTimers.css 3",
  "DiagramLayout.css 1",
  "EngineeringTable.css 21",
  "ImageReview.css 2",
  "KitchenControls.css 7",
  "MealCompletion.css 2",
  "MealEditor.css 2",
  "MealPrintSheet.css 1",
  "MealRecord.css 1",
  "MealReference.css 2",
  "MealTotals.css 2",
  "RecipePrintSheet.css 6",
  "StoredPicture.css 4",
  "TaskActions.css 1",
  "Timeline.css 1",
  "platform.css 14",
];

it("the list of old files is exact and sorted", () => {
  const files = OLD_COLORS.map((line) => line.split(" ")[0]);
  expect(files).toEqual([...new Set(files)].sort());
  expect(counted(everything)).toEqual(OLD_COLORS);
});

/** Panels that are made of the parts, outside their folders and beside those that are not yet. */
const NEW_PANELS = [
  "AccountPanel",
  "BundleImport",
  "BundlePanel",
  "Catalog",
  "ChallengeAnswer",
  "ChallengeExport",
  "ChallengePanel",
  "ChoicePicker",
  "ComponentLinks",
  "DinnerTime",
  "EstimatePolicy",
  "EvaluationPanel",
  "FoodMerge",
  "FoodMergeUndo",
  "FoodSplit",
  "IngredientReview",
  "MeasurementEvidencePanel",
  "MeasurementPanel",
  "PreferencesPanel",
  "QualificationReport",
  "QueuedRun",
  "RecipeEditor",
  "RecipeLibrary",
  "SignIn",
  "SpanReviewPanel",
  "TrainingExport",
  "foodMergeEffects",
];
// U09A redraws `RecipeDiagram`, which has the classes of the old diagram until then.
const parts = Object.entries(everything).filter(
  ([path]) =>
    /^\.\/(parts(-page)?|dish|pages|editor|foods|recipes?|review|cooking|stock)\/(?!RecipeDiagram).*\.tsx?$/.test(
      path,
    ) || NEW_PANELS.some((name) => path === `./${name}.tsx`),
);

/** What is wrong with the classes and styles in a file of parts or a page. */
function strays(tsx: string, known: (name: string) => boolean) {
  const named = [...tsx.matchAll(/className="([^"]*)"/g)].map((m) => m[1]);
  // Classes also stand in other strings. One such class makes the whole string a list of them.
  const lists = [...tsx.matchAll(/"([^"\n]*)"/g)]
    .map((match) => match[1])
    .filter((text) => !/[A-Z]/.test(text) && text.split(" ").some(known));
  const names = new Set(
    [...named, ...lists].flatMap((list) => list.split(" ")),
  );
  names.delete("");
  return [
    ...[...names].filter(
      (name) =>
        !(known(name) || name === "peer") ||
        // Its own font, size, radius, shadow or time.
        /(?:^|:)-?(?:text|font|leading|tracking|rounded[\w-]*|shadow|duration|ease|animate)-(?:\[|\(|\d)/.test(
          name,
        ) ||
        // Something that moves although the device asks for less motion.
        (/(?:^|:)-?(?:transition|animate|translate|scale|rotate|duration)\b/.test(
          name,
        ) &&
          !name.includes("motion-safe:")),
    ),
    ...(tsx.match(
      /\b(?:font(?:Size|Family|Weight)|borderRadius|boxShadow|lineHeight|transition|animation)(?=:)/g,
    ) ?? []),
  ];
}

it("parts and pages take colors, fonts, sizes and radii from the theme", async () => {
  const require = createRequire(import.meta.url);
  const tailwind = await compile(theme, {
    loadStylesheet: (id, base) => {
      const path = require.resolve(id);
      return Promise.resolve({
        path,
        base,
        content: readFileSync(path, "utf8"),
      });
    },
  });
  // Tailwind gives a class that the theme does not know no style, and says nothing.
  const seen = new Map<string, boolean>();
  const known = (name: string) => {
    if (!seen.has(name)) {
      const before = tailwind.build([]);
      seen.set(name, tailwind.build([name]) !== before);
    }
    return seen.get(name)!;
  };
  expect(
    strays(
      'a className="flex text-2xl bg-red-500 text-[1rem]" b "p-1 rounded-[3px] transition motion-safe:transition duration-150" "No class" style={{ fontSize: 3 }}',
      known,
    ),
  ).toEqual([
    "text-2xl",
    "bg-red-500",
    "text-[1rem]",
    "rounded-[3px]",
    "transition",
    "duration-150",
    "fontSize",
  ]);
  expect(parts.length).toBeGreaterThan(10);
  expect(parts.map(([path]) => path)).toEqual(
    expect.arrayContaining(NEW_PANELS.map((name) => `./${name}.tsx`)),
  );
  expect(
    parts.flatMap(([path, tsx]) =>
      strays(tsx, known).map((stray) => `${path} ${stray}`),
    ),
  ).toEqual([]);
});

it("parts and pages have no sheet of their own", () => {
  expect(
    Object.keys(everything).filter((path) => /^\.\/.+\/.*\.css$/.test(path)),
  ).toEqual([]);
});
