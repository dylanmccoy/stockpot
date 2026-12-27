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

// Only for a print or kitchen rule about another component's part, which has to stay in its sheet.
const KNOWN = [
  // RecipePrintSheet starts a page between the sections of a diagram, which only a printed one has.
  "PaperTable engineering-table-section",
  // MealPrintSheet keeps these words on the page of the first step they are about.
  "RecipeProse as-written",
];

it("keeps shared classes in platform.css", () => {
  // Vitest can hand over a stylesheet as an empty file.
  expect(sheets.filter(([, text]) => !text.includes("{"))).toEqual([]);
  expect(borrowed(sheets, components).sort()).toEqual(KNOWN);
});

/** The classes of the shared sheet that no component has in a `className`. */
function unused(css: string, tsx: typeof components) {
  const names = new Set(tsx.flatMap(([, text]) => used(text)));
  return [...new Set(styled(css))].filter((name) => !names.has(name));
}

it("every class of platform.css is used", () => {
  expect(
    unused(".a { top: 0 } .b, .c:hover { top: 0 } .d { top: 0 }", [
      ["A", '<p className="x a" /> // .b'],
      // A variable and words in a text are no use of a class.
      ["B", 'const { c } = now; <p title="d">The c is over</p>'],
    ]),
  ).toEqual(["b", "c", "d"]);
  const [, shared] = sheets.find(([name]) => name === "platform")!;
  expect(unused(shared, components)).toEqual([]);
  expect(unused(".session { border: 0 }", components)).toEqual(["session"]);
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

it("the colours of the theme are the only ones", () => {
  expect(counted(everything)).toEqual([]);
});

/** Panels that are made of the parts, outside their folders. */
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
  "ConversionReview",
  "ConversionTransfer",
  "CookSession",
  "CookTimers",
  "CookingPart",
  "DiagramConnections",
  "DiagramLayout",
  "DeleteMeal",
  "DiagramStep",
  "DinnerTime",
  "EngineeringEditor",
  "EngineeringTable",
  "Equipment",
  "EstimatePolicy",
  "EvaluationPanel",
  "FoodMerge",
  "FoodMergeUndo",
  "FoodSplit",
  "HistoryPanel",
  "IngredientReview",
  "InterchangePanel",
  "KitchenControls",
  "LocalCheckPanel",
  "LocalConversionPanel",
  "LocalRequest",
  "MealEditor",
  "MealReference",
  "MealTotals",
  "MeasurementEvidencePanel",
  "MeasurementPanel",
  "PlanBatches",
  "Points",
  "PreferencesPanel",
  "PreparedStock",
  "PromoteGroup",
  "PromptExchangePanel",
  "QualificationReport",
  "Question",
  "QueuedRun",
  "QuickQuantity",
  "RecipeEditor",
  "RecipeLibrary",
  "RefreshPanel",
  "RegenerateStage",
  "ScheduleForm",
  "SignIn",
  "SpanReviewPanel",
  "TaskActions",
  "Timeline",
  "TrainingExport",
  "VerticalStages",
  "diagramReading",
  "foodMergeEffects",
];
const parts = Object.entries(everything).filter(
  ([path]) =>
    /^\.\/(parts(-page)?|dish|pages|editor|foods|images|recipes?|review|cooking|finish|meals|stock)\/.*\.tsx?$/.test(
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

it("no old look", () => {
  const old = Object.entries(everything).filter(([, text]) =>
    /data-old|@layer old/.test(text),
  );
  expect(old.map(([path]) => path)).toEqual([]);
});

/** The start of each `<button>` that says nothing of a press. */
const still = (tsx: string) =>
  tsx
    .split("<button")
    .slice(1)
    .map((rest) => rest.slice(0, rest.search(/<\/button>|\/>/)))
    .filter((button) => !/presses/.test(button));

it("every button shrinks under a press", () => {
  expect(
    still('<button className="presses p-1">A</button><button>B</button>'),
  ).toHaveLength(1);
  expect(
    parts.flatMap(([path, tsx]) =>
      path.includes("fixture") ? [] : still(tsx).map(() => path),
    ),
  ).toEqual([]);
});

it("no browser confirm box", () => {
  const require = createRequire(import.meta.url);
  const { overrides, parserOptions } = require("../../.eslintrc.cjs") as {
    overrides: Array<{ files: string[]; rules: Record<string, unknown> }>;
    parserOptions: { ecmaVersion: number; sourceType: string };
  };
  // It comes without types.
  const { Linter } = require("eslint") as {
    Linter: new () => { verify: (code: string, config: object) => object[] };
  };
  const { rules } = overrides.find(
    ({ files, rules }) =>
      files[0] === "src/platform/**/*.{ts,tsx}" &&
      rules["no-restricted-globals"],
  )!;
  const { ecmaVersion, sourceType } = parserOptions;
  const refused = (code: string) =>
    new Linter().verify(code, {
      rules,
      env: { browser: true, es2022: true },
      parserOptions: { ecmaVersion, sourceType },
    }).length;
  for (const code of [
    'confirm("x")',
    'window.confirm("x")',
    'globalThis["alert"]("x")',
    'self.prompt("x")',
    "const { confirm } = window",
    "const ask = confirm",
  ])
    expect(refused(code), code).toBe(1);
  for (const code of [
    "const confirm = () => 1; confirm()",
    "function confirm() {} confirm()",
    "const say = { alert: 1 }; say.alert",
  ])
    expect(refused(code), code).toBe(0);
});
