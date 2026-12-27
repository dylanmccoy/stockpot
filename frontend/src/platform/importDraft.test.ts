import { expect, test } from "vitest";
import type { Document } from "./api";
import { groupTitle } from "./recipeDocument";
import {
  addedFor,
  answered,
  answersToSend,
  canTakeBack,
  closeBox,
  divided,
  fitting,
  fromOriginal,
  inStep,
  marked,
  EFFECTS,
  moved,
  movedOnto,
  stillOpen,
  takenBack,
  toOtherList,
  untouched,
  withCarried,
  without,
  type Draft,
  type Field,
} from "./review/draft";
import { placeInOriginal } from "./review/Original";
import { lineParts } from "./review/lineParts";
import {
  dal,
  FLOUR,
  HEAT,
  imported,
  lines,
  MILK,
  SALT,
} from "./review.fixture";

const texts = (doc: Document, field: Field = "ingredients") =>
  doc[field].map((line) => {
    const section = groupTitle(doc, field, line);
    return (section && section + ": ") + line.text;
  });
const box = (draft: Draft, at: string, text: string, section = "") =>
  closeBox({ ...draft, box: { at, text, section } });

const view = imported({
  doubts: [FLOUR, MILK, SALT, HEAT],
  split_lines: { salt: ["Salt, to taste", "Pepper, to taste"] },
});
const start = untouched(view);
/** The server found nothing to look at. */
const nothing = {
  review_reasons: [],
  reason_lines: {},
  doubt_ids: [],
  doubt_lines: {},
};

test("each answer changes the document as it says", () => {
  const after = (asked: typeof FLOUR, answer: Parameters<typeof answered>[2]) =>
    answered(start, asked, answer, view).document;
  expect(texts(after(FLOUR, "remove"))).toEqual(["Salt and pepper, to taste"]);
  expect(after(FLOUR, "keep")).toEqual(start.document);
  expect(texts(after(MILK, "add"))).toEqual([
    "2 cups flour",
    "3 cups milk",
    "Salt and pepper, to taste",
  ]);
  expect(after(MILK, "leave_out")).toEqual(start.document);
  expect(texts(after(SALT, "split"))).toEqual([
    "2 cups flour",
    "Salt, to taste",
    "Pepper, to taste",
  ]);
  expect(texts(after(HEAT, "page"), "steps")[1]).toBe("Bake at 350 degrees.");
  expect(after(HEAT, "data")).toEqual(start.document);
});

test("one text takes the place of two lines, unless they already say it", () => {
  const doc = {
    ...dal,
    steps: lines("s", "Mix.", "Bake at 375 degrees", "for 20 minutes.", "Eat."),
  };
  const asked = {
    ...HEAT,
    more_line_ids: ["s3"],
    page_text: "Bake at 350 degrees for 20 minutes.",
    data_text: "Bake at 375 degrees for  20 minutes.",
  };
  const item = imported({ document: doc, doubts: [asked] });
  const page = answered(untouched(item), asked, "page", item).document;
  expect(texts(page, "steps")).toEqual(["Mix.", asked.page_text, "Eat."]);
  expect(page.steps[1].id).toBe("s2");
  const data = answered(untouched(item), asked, "data", item).document;
  expect(texts(data, "steps")).toEqual(doc.steps.map(({ text }) => text));
});

test("a text that is too long for one line becomes several", () => {
  expect(fitting("x".repeat(4000))).toHaveLength(1);
  const long = "Fold it over and let it rest. ".repeat(300).trim();
  const parts = fitting(long);
  expect(parts).toHaveLength(3);
  expect(Math.max(...parts.map((part) => part.length))).toBeLessThan(4001);
  expect(parts.join(" ")).toBe(long);
  const cakes = "x" + "🍰".repeat(3000);
  expect(fitting(cakes).join("")).toBe(cakes);
  expect(fitting(cakes).every((part) => !/^[\uDC00-\uDFFF]/.test(part))).toBe(
    true,
  );

  // The page can word one step in several lines.
  const asked = { ...HEAT, page_text: long };
  const item = imported({ doubts: [asked] });
  const before = untouched(item);
  const after = answered(before, asked, "page", item);
  expect(texts(after.document, "steps")).toEqual([
    "Rinse the lentils.",
    ...parts,
  ]);
  expect(takenBack(after, before, after).document).toEqual(before.document);
});

test("two lines that lack at one place keep the order of the page", () => {
  const eggs = { ...MILK, id: "eggs", page_text: "2 eggs" };
  const doc = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Batter" }],
    ingredients: lines("i", ["2 cups flour", "g"], ["1 tsp salt", "g"]),
  };
  const item = imported({ document: doc, doubts: [MILK, eggs] });
  for (const order of [
    [MILK, eggs],
    [eggs, MILK],
  ]) {
    const done = order.reduce(
      (now, each) => answered(now, each, "add", item),
      untouched(item),
    );
    expect(texts(done.document)).toEqual([
      "Batter: 2 cups flour",
      "Batter: 3 cups milk",
      "Batter: 2 eggs",
      "Batter: 1 tsp salt",
    ]);
  }
  // The line it follows is gone, so it takes the place of that.
  const gone = {
    ...untouched(item),
    document: without(item.document, ["i1"]),
  };
  expect(texts(answered(gone, MILK, "add", item).document)[0]).toBe(
    "3 cups milk",
  );
});

test("rows of a line become lines, and what was read in the old words goes", () => {
  const read = { requirements: [], unresolved: [] };
  const doc = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Dough" }],
    ingredients: [
      { id: "i1", text: "2 cups flour", group: "g", interpretation: read },
      { id: "i2", text: "2 eggs", group: "g", interpretation: read },
    ],
  };
  const from = untouched(imported({ document: doc }));
  const { document: two } = box(
    from,
    "i1",
    "2 cups flour\n\n 1 tsp salt ",
    "Dough",
  );
  expect(texts(two)).toEqual([
    "Dough: 2 cups flour",
    "Dough: 1 tsp salt",
    "Dough: 2 eggs",
  ]);
  expect(two.ingredients[0]).toEqual(doc.ingredients[0]);
  expect(two.ingredients[1]).not.toHaveProperty("interpretation");
  expect(two.ingredients[1].id).toMatch(/^temp:/);
  const { document: other } = box(from, "i1", "3 cups flour", "Dough");
  expect(other.ingredients[0]).toEqual({
    id: "i1",
    text: "3 cups flour",
    group: "g",
    unresolved: false,
  });
  expect(texts(box(from, "i1", " \n ", "Dough").document)).toEqual([
    "Dough: 2 eggs",
  ]);
  expect(texts(box(from, "new:ingredients", "a\nb").document).slice(2)).toEqual(
    ["a", "b"],
  );
});

test("a section is made, joined, left and gone with its last line", () => {
  const doc = {
    ...dal,
    ingredients: lines("i", "2 cups flour", "1 egg", "1 cup sugar"),
  };
  const from = untouched(imported({ document: doc }));
  const icing = box(from, "i3", "1 cup sugar", " Icing ");
  expect(texts(icing.document)[2]).toBe("Icing: 1 cup sugar");
  const joined = box(icing, "i1", "2 cups flour", "Icing");
  expect(texts(joined.document)).toEqual([
    "1 egg",
    "Icing: 1 cup sugar",
    "Icing: 2 cups flour",
  ]);
  expect(joined.document.ingredient_groups).toHaveLength(1);
  const left = ["i1", "i3"].reduce(
    (now, id) =>
      box(now, id, now.document.ingredients.find((l) => l.id === id)!.text),
    joined,
  );
  expect(left.document.ingredient_groups).toEqual([]);
  expect(texts(without(icing.document, ["i3"]))).toEqual([
    "2 cups flour",
    "1 egg",
  ]);
  expect(without(icing.document, ["i3"]).ingredient_groups).toEqual([]);
});

test("a line moves one place, then into the section beside it", () => {
  const doc = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Icing" }],
    ingredients: lines("i", "flour", "egg", ["sugar", "g"]),
  };
  const once = moved(doc, "i1", 1);
  expect(texts(once)).toEqual(["egg", "flour", "Icing: sugar"]);
  const twice = moved(once, "i1", 1);
  expect(texts(twice)).toEqual(["egg", "Icing: flour", "Icing: sugar"]);
  expect(texts(moved(twice, "i1", 1))).toEqual([
    "egg",
    "Icing: sugar",
    "Icing: flour",
  ]);
  expect(moved(doc, "i1", -1)).toEqual(doc);
});

test("a line that goes to the other list is a new one there", () => {
  const doc = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Dough" }],
    ingredients: lines("i", ["2 eggs", "g"], ["Bake for 20 minutes.", "g"]),
  };
  const from = untouched(imported({ document: doc }));
  const open = {
    ...from,
    box: { at: "i2", text: "Bake for 25 minutes.\nEat.", section: "Dough" },
  };
  const { document: done, box: closed } = toOtherList(open, "i2");
  expect(closed).toBeNull();
  expect(texts(done)).toEqual(["Dough: 2 eggs"]);
  expect(texts(done, "steps").slice(2)).toEqual([
    "Bake for 25 minutes.",
    "Eat.",
  ]);
  for (const line of done.steps.slice(2)) {
    expect(line.id).toMatch(/^temp:/);
    expect(line.group).toBeNull();
  }
});

test("what a reason offers changes only its lines", () => {
  const doc = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Icing" }],
    ingredients: lines("i", "For the dough:", "2 cups flour", "1 egg", [
      "1 cup sugar",
      "g",
    ]),
    steps: lines("s", "1 Mix it", "2) Bake it", "3 Serve it", "2 eggs go in"),
  };
  const section = EFFECTS.section(doc, ["i1"]);
  expect(texts(section)).toEqual([
    "For the dough: 2 cups flour",
    "For the dough: 1 egg",
    "Icing: 1 cup sugar",
  ]);
  expect(section.ingredient_groups?.map(({ title }) => title)).toEqual([
    "For the dough",
    "Icing",
  ]);
  expect(
    texts(
      EFFECTS.unnumbered(doc, ["s1", "s2", "s3"], imported({ document: doc })),
      "steps",
    ),
  ).toEqual(["Mix it", "Bake it", "Serve it", "2 eggs go in"]);
  expect(divided("Add the salt.Bake the bun. Wait 1.5 hours.")).toBe(
    "Add the salt.\nBake the bun. Wait 1.5 hours.",
  );
});

test("only a number that counts a step goes", () => {
  const document = {
    ...dal,
    ingredients: lines("i", "4 cups milk"),
    steps: lines("s", "1 Mix it", "2 Bake it", "3 Serve it", "Eat it"),
  };
  const page = { page_text: "4) Eat it", data_text: "Eat it" };
  const from = imported({
    document,
    doubts: [{ ...HEAT, line_id: "s4", ...page }],
  });
  const after = (draft: Draft) => {
    const { document: doc } = draft;
    const ids = doc.steps.map(({ id }) => id!);
    return texts(EFFECTS.unnumbered(doc, ids, from), "steps");
  };
  const first = untouched(from);
  // An edit further on in the step leaves its number one that was read.
  expect(after(box(first, "s2", "2 Bake it well"))).toEqual([
    "Mix it",
    "Bake it well",
    "Serve it",
    "Eat it",
  ]);
  expect(after(box(first, "s1", "1 cup milk goes in"))[0]).toBe(
    "1 cup milk goes in",
  );
  expect(after(box(first, "s1", "2 ½ cups milk go in"))[0]).toBe(
    "2 ½ cups milk go in",
  );
  expect(after(box(first, "s1", "Mix it"))[0]).toBe("Mix it");
  expect(after(answered(first, from.doubts[0], "page", from))[3]).toBe(
    "Eat it",
  );
  // It was read as an amount.
  expect(after(toOtherList(first, "i1"))[4]).toBe("4 cups milk");
});

test("an answer closes the box of its own line only", () => {
  const openAt = (at: string, text: string, section = ""): Draft => ({
    ...start,
    box: { at, text, section },
  });
  for (const other of [
    openAt("title", "Coc"),
    openAt("s1", "Rinse"),
    openAt("new:steps", "Eat"),
  ])
    for (const [doubt, answer] of [
      [FLOUR, "keep"],
      [SALT, "split"],
      [FLOUR, "remove"],
      [MILK, "add"],
    ] as const) {
      const after = answered(other, doubt, answer, view);
      expect(after.box).toEqual(other.box);
      expect(after.document.title).toBe(dal.title);
    }
  // The section that was typed there stays with the line.
  const split = answered(
    openAt("i2", "Salt and pepper, to taste", "Icing"),
    SALT,
    "split",
    view,
  );
  expect(texts(split.document).slice(1)).toEqual(
    view.split_lines.salt!.map((text) => "Icing: " + text),
  );
  const page = answered(openAt("s2", "Bake it", "Icing"), HEAT, "page", view);
  expect(texts(page.document, "steps")[1]).toBe("Icing: Bake at 350 degrees.");
});

test("closing a box undoes nothing that was done while it was open", () => {
  const document = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Icing" }],
    ingredients: lines("i", "1 egg", ["1 cup sugar", "g"]),
  };
  const from = untouched(imported({ document }));
  const open = { at: "i1", text: "1 egg", section: "" };
  const move = (draft: Draft) =>
    inStep(draft, { ...draft, document: moved(draft.document, "i1", 1) });
  const inIcing = move({ ...from, box: open });
  expect(texts(closeBox(inIcing).document)[0]).toBe("Icing: 1 egg");
  // What was typed stays.
  const typed = move({ ...from, box: { ...open, text: "2 eggs" } });
  expect(texts(closeBox(typed).document)[0]).toBe("Icing: 2 eggs");
  const named = move({ ...from, box: { ...open, section: "Dough" } });
  expect(texts(closeBox(named).document)).toContain("Dough: 1 egg");

  const headed = {
    ...dal,
    ingredients: lines("i", "For the dough:", "2 cups flour"),
  };
  const before = untouched(imported({ document: headed }));
  const after = {
    ...before,
    document: EFFECTS.section(before.document, ["i1"]),
  };
  const back = takenBack(
    {
      ...after,
      box: { at: "i2", text: "3 cups flour", section: "For the dough" },
    },
    before,
    after,
  );
  expect(texts(closeBox(back).document)).toEqual([
    "For the dough:",
    "3 cups flour",
  ]);
});

test("“Keep it” keeps what was typed in the open line", () => {
  const typing = (text: string) =>
    answered(
      { ...start, box: { at: "i1", text, section: "" } },
      FLOUR,
      "keep",
      view,
    );
  const kept = typing("3 cups flour");
  expect(texts(kept.document)[0]).toBe("3 cups flour");
  expect(kept.box).toBeNull();
  expect(texts(typing(" ").document)[0]).toBe("2 cups flour");
});

test("where a line stands in the original", () => {
  const item = imported({
    document: {
      ...dal,
      ingredients: lines("i", "1/2 cup milk", "1 1/2 cups rye", "Butter"),
    },
  });
  const texts = [
    "Milk bread",
    "½ cup milk",
    "1½ cups rye",
    "1½ cups rye flour",
  ];
  item.evidence.spans = texts.map((text, locator) => ({
    ...item.evidence.spans[0],
    locator,
    text,
  }));
  expect(placeInOriginal(item, "i1")).toBe(1);
  expect(placeInOriginal(item, "i2")).toBe(2);
  expect(placeInOriginal(item, "i3")).toBeNull();
  // One that was put in from there keeps its place, also after an edit or a move.
  const added = fromOriginal(3);
  const doc = {
    ...dal,
    steps: [...dal.steps, { id: added, text: "Rye", group: null }],
  };
  const moved = toOtherList({ ...start, document: doc }, added).document;
  expect(placeInOriginal(item, added)).toBe(3);
  expect(
    placeInOriginal(item, moved.ingredients[moved.ingredients.length - 1].id!),
  ).toBe(3);
});

test("Undo puts a step that went to another section back in its place", () => {
  const steps = ["Mix.", "Knead.", "Rest.", "Bake."];
  const document = {
    ...dal,
    instruction_groups: [{ id: "g", title: "Glaze" }],
    steps: lines("s", ...steps, ["Whisk.", "g"]),
  };
  const knead = { ...HEAT, page_text: null, answers: ["keep", "remove"] };
  const item = imported({ document, doubts: [knead as typeof HEAT] });
  const from = {
    ...untouched(item),
    box: { at: "s2", text: "Knead.", section: "Glaze" },
  };
  const after = answered(from, knead as typeof HEAT, "keep", item);
  expect(texts(after.document, "steps")).toEqual([
    "Mix.",
    "Rest.",
    "Bake.",
    "Glaze: Whisk.",
    "Glaze: Knead.",
  ]);
  expect(takenBack(after, from, after).document).toEqual(document);
  // What was done to other lines since stays: new words, another order, a line more and one less.
  const doc = moved(box(after, "s3", "Rest it.").document, "s4", -1);
  const later = box({ ...after, document: doc }, "new:steps", "Eat.");
  expect(texts(takenBack(later, from, after).document, "steps")).toEqual([
    "Mix.",
    "Knead.",
    "Bake.",
    "Rest it.",
    "Glaze: Whisk.",
    "Eat.",
  ]);
  const less = { ...after, document: without(after.document, ["s1"]) };
  expect(texts(takenBack(less, from, after).document, "steps")[0]).toBe(
    "Knead.",
  );
  // A change that moved nothing leaves a later order alone.
  const only = { ...document, steps: lines("s", "Mix.", "Knead.", "Bake.") };
  const start2 = {
    ...untouched(imported({ document: only })),
    box: { at: "s3", text: "Bake.", section: "Oven" },
  };
  const named = closeBox(start2);
  const swapped = { ...named, document: moved(named.document, "s1", 1) };
  expect(texts(takenBack(swapped, start2, named).document, "steps")).toEqual([
    "Knead.",
    "Mix.",
    "Bake.",
  ]);
});

test("Undo opens no box over a later edit", () => {
  const before = {
    ...start,
    box: { at: "i1", text: "3 cups flour", section: "" },
  };
  const after = answered(before, FLOUR, "keep", view);
  expect(takenBack(after, before, after).box).toEqual(before.box);
  const later = {
    ...after,
    document: moved(after.document, "i2", -1),
  };
  expect(takenBack(later, before, after).box).toEqual(before.box);
  const grouped = box(after, "i1", "3 cups flour", "Dough");
  expect(takenBack(grouped, before, after).box).toBeNull();
});

test("Undo keeps later edits", () => {
  const split = answered(start, SALT, "split", view);
  const later = box(split, "s2", "Bake at 200 degrees.");
  const back = takenBack(later, start, split);
  expect(texts(back.document)).toEqual(texts(dal));
  expect(back.document.ingredients[1]).toEqual(dal.ingredients[1]);
  expect(texts(back.document, "steps")[1]).toBe("Bake at 200 degrees.");
  expect(back.answers).toEqual({});
  expect(stillOpen(back, view, null).doubts).toContain(SALT);

  // Two answers, and the first one is taken back.
  const flourless = answered(start, FLOUR, "remove", view);
  const both = answered(flourless, SALT, "split", view);
  const kept = takenBack(both, start, flourless);
  expect(texts(kept.document)).toEqual([
    "2 cups flour",
    "Salt, to taste",
    "Pepper, to taste",
  ]);
  expect(Object.keys(kept.answers)).toEqual(["salt"]);
});

test("Undo brings a section back with its lines", () => {
  const doc = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Icing" }],
    ingredients: lines("i", "2 cups flour", ["1 cup sugar", "g"]),
  };
  const from = untouched(imported({ document: doc }));
  const gone = { ...from, document: without(from.document, ["i2"]) };
  expect(gone.document.ingredient_groups).toEqual([]);
  expect(takenBack(gone, from, gone).document).toEqual(from.document);
});

test("Undo gives back the text that an answer closed", () => {
  const open = { ...start, box: { at: "i1", text: "2 cups fl", section: "" } };
  const removed = answered(open, FLOUR, "remove", view);
  expect(removed.box).toBeNull();
  expect(takenBack(removed, open, removed).box).toEqual(open.box);
});

test("Undo is offered only while its lines are as the change left them", () => {
  const can = (now: Draft, after: Draft) => canTakeBack(now, start, after);
  const split = answered(start, SALT, "split", view);
  expect(can(split, split)).toBe(true);
  expect(can(box(split, "s2", "Bake it."), split)).toBe(true);
  expect(can(box(split, "i1", "3 cups flour"), split)).toBe(true);
  // Undo would bring the whole line back over these words, or drop them.
  const id = SALT.line_id!;
  expect(can(box(split, id, "Sea salt"), split)).toBe(false);
  const typing = { ...split, box: { at: id, text: "Sea salt", section: "" } };
  expect(can(typing, split)).toBe(false);
  const opened = { ...typing, box: { ...typing.box, text: "Salt, to taste" } };
  expect(can(opened, split)).toBe(true);
  // A line that went back to its list by hand would be there twice.
  const away = toOtherList(start, "i1");
  const there = away.document.steps[away.document.steps.length - 1].id!;
  expect(can(away, away)).toBe(true);
  expect(can(toOtherList(away, there), away)).toBe(false);
});

test("an open line in which nothing was typed follows an Undo", () => {
  const after = answered(start, SALT, "split", view);
  const at = SALT.line_id!;
  const open = { ...after, box: { at, text: "Salt, to taste", section: "" } };
  const back = takenBack(open, start, after);
  expect(back.box?.text).toBe("Salt and pepper, to taste");
  expect(texts(closeBox(back).document)).toEqual(texts(dal));
});

const knew = view.doubts.map(({ id }) => id);

test("an edit settles a doubt by hand or by what the server says", () => {
  const ids = (draft: Draft, now: Parameters<typeof stillOpen>[2] = null) =>
    stillOpen(draft, view, now).doubts.map(({ id }) => id);
  expect(ids(start)).toEqual(["flour", "milk", "salt", "heat"]);
  const edited = box(start, "i1", "3 cups flour");
  expect(ids(edited)).toEqual(["milk", "salt", "heat"]);
  const now = { ...nothing, knew, doubt_ids: ["milk", "salt", "heat"] };
  expect(ids(start, now)).toEqual(["milk", "salt", "heat"]);
  // One that came after the question is still open.
  expect(ids(start, { ...now, knew: knew.slice(1) })).toContain("flour");
});

test("an added line settles its own doubt and not another with the same words", () => {
  const twin = { ...MILK, id: "twin", after_line_id: "i2" };
  const item = imported({ doubts: [MILK, twin] });
  const added = answered(untouched(item), MILK, "add", item);
  const now = { ...nothing, knew: ["milk", "twin"] };
  expect(stillOpen(added, item, now).doubts).toEqual([twin]);
});

test("what is sent names every doubt that was shown", () => {
  const added = answered(start, MILK, "add", view);
  expect(answersToSend(added, view, [HEAT])).toEqual([
    // An edit settled the flour and the salt, and the oven was left open.
    { id: "flour", answer: "keep" },
    { id: "milk", answer: "add" },
    { id: "salt", answer: "keep" },
    { id: "heat", answer: null },
  ]);
  const typed = { ...MILK, id: "typed" };
  const item = imported({ doubts: [typed] });
  expect(answersToSend(untouched(item), item, [])).toEqual([
    { id: "typed", answer: null },
  ]);
});

test("edits moved onto a newer version keep the answers that still count", () => {
  const added = answered(
    answered(start, MILK, "add", view),
    FLOUR,
    "keep",
    view,
  );
  const latest = imported({ draft_id: "two", doubts: [MILK] });
  const doc = {
    ...added.document,
    ingredients: added.document.ingredients.map((line, at) =>
      at === 1 ? { ...line, id: null } : line,
    ),
  };
  const next = movedOnto(added, latest, doc, start.document);
  expect(next.answers).toEqual({ milk: "add" });
  expect(next.document.ingredients[1].id).toBe(addedFor(MILK));
});

test("an open doubt goes along with a line that the newer version lacks", () => {
  const from = untouched(view);
  const at = from.document.ingredients.findIndex(
    ({ id }) => id === FLOUR.line_id,
  );
  const without = from.document.ingredients.filter((_, i) => i !== at);
  const latest = imported({
    document: { ...from.document, ingredients: without },
    doubts: [MILK],
  });
  const lacking = {
    ...from.document,
    ingredients: from.document.ingredients.map((line, i) =>
      i === at ? { ...line, id: null } : line,
    ),
  };
  const next = movedOnto(from, latest, lacking, from.document);
  const all = withCarried(latest, next);
  const mine = all.doubts.find(({ id }) => id === FLOUR.id)!;
  expect(next.document.ingredients[at].id).toBe(mine.line_id);
  expect(stillOpen(next, all, null).doubts).toEqual([MILK, mine]);
  // The server is not told of a doubt that it does not have.
  expect(answersToSend(next, latest, [MILK])).toHaveLength(1);
  const unsure = (draft: Draft, now: Parameters<typeof stillOpen>[2] = null) =>
    marked(draft, stillOpen(draft, all, now).doubts).ingredients[at].unresolved;
  expect(unsure(next)).toBe(true);
  const kept = answered(next, mine, "keep", all);
  expect(unsure(kept)).toBe(false);
  expect(stillOpen(kept, all, null).doubts).toEqual([MILK]);

  // The server says of every line whether a step uses it.
  const says = (lines: string[]) => ({
    ...nothing,
    knew: [MILK.id],
    doubt_ids: [MILK.id],
    doubt_lines: { no_step_uses: lines },
  });
  expect(unsure(next, says([mine.line_id!]))).toBe(true);
  expect(unsure(next, says([]))).toBe(false);
  // A save that failed left its marks.
  const failed = { ...next, document: marked(next, [mine]) };
  expect(unsure(failed, says([]))).toBe(false);

  // Moved once more, onto a version that still lacks it and one that has it again.
  const again = movedOnto(next, latest, lacking, from.document);
  expect(withCarried(latest, again).doubts).toHaveLength(2);
  const back = imported({
    document: { ...from.document, ingredients: next.document.ingredients },
    doubts: [MILK],
  });
  const home = movedOnto(next, back, next.document, from.document);
  expect(withCarried(back, home).doubts).toEqual([MILK]);
  const returned = movedOnto(failed, back, failed.document, from.document);
  expect(returned.document.ingredients[at].unresolved).toBe(false);

  // An answer or other words settled it before.
  for (const settled of [
    answered(from, FLOUR, "keep", view),
    { ...from, document: { ...dal, ingredients: without } },
  ]) {
    const { doubts } = withCarried(
      latest,
      movedOnto(settled, latest, settled.document, from.document),
    );
    expect(doubts).toEqual([MILK]);
  }
});

test("an open box goes along to a newer version", () => {
  const grouped = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Dough" }],
    ingredients: lines("i", ["2 cups flour", "g"], "1 egg"),
  };
  const from = untouched(imported({ document: grouped }));
  const newer = {
    ...grouped,
    title: "Red dal",
    ingredient_groups: [{ id: "g", title: "Base" }],
    ingredients: grouped.ingredients.map((line, at) =>
      at === 1 ? { ...line, id: null } : line,
    ),
  };
  const latest = imported({ draft_id: "two", document: newer });
  const after = (at: string, text: string, section = "") =>
    movedOnto(
      { ...from, box: { at, text, section } },
      latest,
      newer,
      from.document,
    );
  // Only opened, so it shows what is there now.
  expect(after("title", "Coconut dal").box?.text).toBe("Red dal");
  expect(after("title", "Dal").box?.text).toBe("Dal");
  const flour = after("i1", "3 cups flour", "Dough");
  expect(texts(closeBox(flour).document)[0]).toBe("Base: 3 cups flour");
  const egg = after("i2", "2 eggs");
  expect(egg.box?.at).toBe("temp:i2");
  expect(texts(closeBox(egg).document)[1]).toBe("2 eggs");
  const adding = after("new:steps", "Eat it.");
  expect(adding.box?.text).toBe("Eat it.");
});

test("a reason goes once each of its lines is gone or fine", () => {
  const item = imported({
    review_reasons: ["heading_as_line", "no_amounts"],
    reason_lines: { heading_as_line: ["i1", "i2"] },
  });
  const from = untouched(item);
  const open = (draft: Draft) => stillOpen(draft, item, null).reasons;
  expect(open(from)).toEqual([
    { code: "heading_as_line", lines: ["i1", "i2"] },
    { code: "no_amounts", lines: [] },
  ]);
  const one = { ...from, fine: ["heading_as_line i1"] };
  expect(open(one)[0]).toEqual({ code: "heading_as_line", lines: ["i2"] });
  const both = { ...one, document: without(one.document, ["i2"]) };
  expect(open(both).map(({ code }) => code)).toEqual(["no_amounts"]);
  expect(open({ ...both, fine: [...both.fine, "no_amounts"] })).toEqual([]);
});

test.each([
  ["1 1/2 tsp kosher salt", "1½ tsp"],
  ["1 can (14 oz) crushed tomatoes", "1 can"],
  ["2-3 cloves garlic", "2-3 cloves"],
  ["about 2 cups flour", "about 2 cups"],
  ["240ml milk", "240ml"],
  ["1 yellow onion", "1"],
  ["80/20 ground beef", ""],
  ["2% milk", ""],
  ["9-inch pie crust", ""],
  ["Salt, 1 tsp", ""],
  ["Salt and pepper, to taste", ""],
])("the amount that “%s” starts with", (text, amount) => {
  const parts = lineParts({ id: null, text });
  const marked = parts.filter(({ kind }) => kind === "amount");
  expect(marked.map((part) => part.text).join()).toBe(amount);
});
