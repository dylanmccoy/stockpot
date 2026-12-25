import { expect, test } from "vitest";
import { readPaste, typedLink } from "./links";

const words = (length: number) => "word ".repeat(length).slice(0, length);
const DAL = "https://example.com/dal";

test.each([
  ["a link", DAL, [DAL]],
  ["spaces around it", `  ${DAL}\n`, [DAL]],
  [
    "words around it",
    "Look at this: www.example.com/dal.",
    ["https://www.example.com/dal"],
  ],
  [
    "brackets around it and inside it",
    "(https://example.com/Dal_(soup))",
    ["https://example.com/Dal_(soup)"],
  ],
  ["capitals", "HTTPS://Example.com/Dal", ["HTTPS://Example.com/Dal"]],
  ["quotes", `“${DAL}”, he said`, [DAL]],
  ["Markdown", `[Dal](${DAL})`, [DAL]],
  ["a query and a fragment", `${DAL}?a=1&b=2#top`, [`${DAL}?a=1&b=2#top`]],
  [
    "three lines, one link twice",
    `${DAL}\nhttps://b.example/x\n${DAL}`,
    [DAL, "https://b.example/x"],
  ],
  ["200 characters beside it", words(199) + "! " + DAL, [DAL]],
])("%s is imported", (_, text, links) => {
  expect(readPaste(text)).toEqual({ kind: "links", links, left: 0 });
});

test("takes the first ten links and counts the others", () => {
  const all = Array.from({ length: 12 }, (_, i) => `${DAL}/${i}`);
  expect(readPaste(all.join("\n"))).toEqual({
    kind: "links",
    links: all.slice(0, 10),
    left: 2,
  });
});

test.each([
  ["201 characters beside a link", words(200) + "! " + DAL],
  ["three lines", "Dal\n1 cup lentils\nBoil them."],
  ["201 characters", words(200) + "!"],
])("%s are a recipe's text", (_, text) => {
  expect(readPaste(text)).toEqual({ kind: "text", text });
});

test.each([
  ["a word", "coconut dal"],
  ["two lines", "coconut\ndal\n"],
  ["200 characters", words(199) + "!"],
  ["an address without a scheme", "example.com/dal"],
  ["only the start of a link", "https://"],
  ["nothing", ""],
  ["a word that ends like one", "awww.nice"],
])("%s is a search", (_, text) => {
  expect(readPaste(text)).toEqual({ kind: "search" });
});

test("a typed link is one link and nothing else", () => {
  expect(typedLink(` ${DAL} `)).toBe(DAL);
  expect(typedLink("www.example.com.")).toBe("https://www.example.com");
  expect(typedLink("http://user:pass@example.org")).toBe(
    "http://user:pass@example.org",
  );
  for (const text of ["dal", "https://", "https:/", `${DAL} soup`, "www."])
    expect(typedLink(text)).toBeNull();
});
