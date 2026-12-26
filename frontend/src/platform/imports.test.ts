import { readdirSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/** Whether an import or export with these names is gone once the types are. */
const onlyTypes = (names?: ts.NamedImportBindings | ts.NamedExportBindings) =>
  !!names &&
  (ts.isNamedImports(names) || ts.isNamedExports(names)) &&
  names.elements.every((each) => each.isTypeOnly);

/** Every path that a file imports or exports from, and whether it still does at run time. */
function pathsIn(file: string, text: string) {
  const found: Array<{ path?: string; runs: boolean }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const runs =
        !clause ||
        !(
          clause.isTypeOnly ||
          (!clause.name && onlyTypes(clause.namedBindings))
        );
      found.push({ path: textOf(node.moduleSpecifier), runs });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const runs = !(node.isTypeOnly || onlyTypes(node.exportClause));
      found.push({ path: textOf(node.moduleSpecifier), runs });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      found.push({ path: textOf(node.arguments[0]), runs: true });
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return found;
}
const textOf = (node?: ts.Expression) =>
  node && ts.isStringLiteralLike(node) ? node.text : undefined;

/** What each file imports at run time, and the paths that lead to no file. */
function follow(
  files: Record<string, string>,
  isFile = (path: string) => path in files,
) {
  const graph = new Map<string, string[]>();
  const lost: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    const next: string[] = [];
    for (const { path, runs } of pathsIn(file, text)) {
      if (path && !path.startsWith(".")) continue; // A package.
      const target =
        path && posix.join(posix.dirname(file), path.replace(/\?.*/, ""));
      const at = ["", ".ts", ".tsx", ".d.ts", "/index.ts", "/index.tsx"]
        .map((end) => target + end)
        .find((each) => target && isFile(each));
      if (!at) lost.push(`${file} ${path ?? "import() without fixed text"}`);
      else if (runs && at in files) next.push(at);
    }
    graph.set(file, next);
  }
  return { graph, lost };
}

/** The shortest way from each file back to itself. Each loop is named once. */
function cycles(graph: Map<string, string[]>) {
  const loops = new Set<string>();
  for (const start of graph.keys()) {
    const seen = new Set<string>();
    const ways = [[start]];
    // It grows while it is read, so the shortest ways come first.
    for (const way of ways) {
      const next = graph.get(way[way.length - 1]) ?? [];
      if (next.includes(start)) {
        const first = way.indexOf([...way].sort()[0]);
        const loop = [...way.slice(first), ...way.slice(0, first)];
        loops.add([...loop, loop[0]].join(" → "));
        break;
      }
      for (const file of next)
        if (!seen.has(file)) {
          seen.add(file);
          ways.push([...way, file]);
        }
    }
  }
  return [...loops].sort();
}

const loopsIn = (files: Record<string, string>) => cycles(follow(files).graph);

it("counts only what is left at run time", () => {
  const back = (text: string) =>
    loopsIn({ "a.ts": 'import { b } from "./b";', "b.ts": text });
  for (const gone of [
    'import type { A } from "./a";',
    'import type A from "./a";',
    'import { type A, type B } from "./a";',
    'export type { A } from "./a";',
    'export { type A } from "./a";',
    'export type * from "./a";',
    'let a: import("./a").A;',
    '// import "./a";\nconst text = `import "./a"`;',
  ])
    expect([gone, back(gone)]).toEqual([gone, []]);
  for (const left of [
    'import { a } from "./a";',
    'import a, { type A } from "./a";',
    'import { a, type A } from "./a";',
    'import * as a from "./a";',
    'import "./a";',
    'export { a } from "./a";',
    'export { a, type A } from "./a";',
    'export * from "./a";',
    'export * as a from "./a";',
    'const a = () => import("./a");',
    "const a = () => import(`./a`);",
  ])
    expect([left, back(left)]).toEqual([left, ["a.ts → b.ts → a.ts"]]);
});

it("names the files of each cycle", () => {
  expect(
    loopsIn({
      "x.ts": 'import "./parts/Row"; import "./parts/Row.css"; import "react";',
      "parts/Row.tsx": 'import "../y.ts"; import "../z";',
      "y.ts": 'import "./parts/Row";',
      "z/index.tsx": 'import "../x";',
      "self.ts": 'import "./self";',
      "free.ts": 'import "./x";',
      "parts/Row.css": "",
    }),
  ).toEqual([
    "parts/Row.tsx → y.ts → parts/Row.tsx",
    "parts/Row.tsx → z/index.tsx → x.ts → parts/Row.tsx",
    "self.ts → self.ts",
  ]);
});

it("fails on a path that leads nowhere", () => {
  expect(
    follow({
      "a.ts":
        'import "./b"; import "./b.css?raw"; import type { S } from "./s"; import "react";',
      "b.ts": 'import type { C } from "./gone"; import("./" + name);',
      "b.css": "",
      "s.d.ts": "",
    }).lost,
  ).toEqual(["b.ts ./gone", "b.ts import() without fixed text"]);
});

it("no import cycle at run time", () => {
  const here = import.meta.dirname;
  const files = Object.fromEntries(
    readdirSync(here, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => /\.tsx?$/.test(path))
      .map((path) => [path, readFileSync(posix.join(here, path), "utf8")]),
  );
  expect(files).toHaveProperty(["imports.test.ts"]);
  const { graph, lost } = follow(files, (path) =>
    Boolean(
      statSync(posix.join(here, path), { throwIfNoEntry: false })?.isFile(),
    ),
  );
  expect(lost).toEqual([]);
  expect(cycles(graph)).toEqual([]);
});
