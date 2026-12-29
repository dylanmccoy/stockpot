import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Link } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { refuse } from "../fakeServer";
import { fakeAudio } from "./audio.fixture";
import { recipePage } from "../recipePage.fixture";
import {
  curryDocument,
  curryRecipe,
  detailsOf,
  listedCook,
  partAt,
  timerOf,
} from "./cooking.fixture";
import { useCooking } from "./useCooking";
import { around, bar, NOON, openPage, panel, pass } from "./household.fixture";
import { stove } from "./stove.fixture";

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  fakeAudio();
});
afterEach(() => {
  vi.useRealTimers();
});

const page = () => screen.getByRole("article");
const list = () => screen.getByRole("region", { name: "Steps" });
const row = (step: number) => within(list()).getAllByRole("listitem")[step - 1];
const tap = async (step: number, seconds = 0.1) => {
  fireEvent.click(screen.getByRole("button", { name: "Go to step " + step }));
  await pass(seconds);
};
/** The list and the card say the same. */
const isAt = (step: number, of = 8) => {
  expect(row(step)).toHaveAttribute("aria-current", "step");
  expect(list().querySelectorAll("[aria-current]")).toHaveLength(1);
  expect(panel()).toHaveTextContent(`Step ${step} of ${of}`);
};
const ELSEWHERE = "The place changed on another device";
const NOT_SAVED =
  "No answer yet, so this step may not be saved. Tap it again, or go on.";
const QUESTION = "may not have arrived";
const time = async (words: string, seconds = 0.1) => {
  fireEvent.click(
    within(list()).getByRole("button", { name: "Start a timer of " + words }),
  );
  await pass(seconds);
};
const bodies = ({ line }: ReturnType<typeof stove>) =>
  line.sent.map(({ body }) => body);

test("back to the step that the server has", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(3);
  isAt(3);
  await pass(10);
  expect(asked()).toEqual([4, 3]);
  await line.sent[1].answer();
  // The first one comes now, and is out of date.
  await line.sent[0].answer();
  await pass(4);
  isAt(3);
  expect(at.pots[0].step).toBe(3);
  expect(asked()).toEqual([4, 3]);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("a tapped step is current before its answer, with what is done", async () => {
  const { line, at } = stove();
  line.holds = true;
  await openPage();
  expect(panel()).toHaveTextContent("Dinner in about 35 min");
  await tap(6);
  isAt(6);
  for (let step = 1; step <= 8; step++) {
    const done = expect(row(step));
    if (step < 6) done.toHaveTextContent("✓ Done");
    else done.not.toHaveTextContent("✓ Done");
  }
  const now = panel()!;
  expect(now).toHaveTextContent("Add 1 can tomatoes and simmer for");
  expect(
    within(now).getByRole("button", { name: /25-30 minutes/ }),
  ).toBeVisible();
  expect(now).toHaveTextContent("Dinner in about 35 min");
  expect(now).not.toHaveTextContent("While it cooks");
  // Back again, what can start meanwhile follows too.
  await tap(4);
  expect(now).toHaveTextContent("While it cooks: mince the garlic");
  expect(at.pots[0].step).toBe(3);
});

test("every step was done before the tap", async () => {
  const { line } = stove({ pots: [{ scope_id: "curry", step: 9 }] });
  line.holds = true;
  await openPage();
  expect(panel()).toHaveTextContent("All steps are done");
  await tap(6);
  isAt(6);
  expect(panel()).not.toHaveTextContent("Dinner");
});

test("a later tap while one hangs", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(5);
  await tap(6);
  isAt(6);
  expect(asked()).toEqual([4]);
  await line.sent[0].answer();
  isAt(6);
  expect(asked()).toEqual([4, 6]);
  expect(line.sent[1].body.version).toBe(11);
  await line.sent[1].answer();
  await pass(0.1);
  isAt(6);
  expect(at.pots[0].step).toBe(6);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("a tap waits for ten seconds at most", async () => {
  const { line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4, 6);
  await tap(6, 3.5);
  expect(asked()).toEqual([4]);
  await pass(1);
  expect(asked()).toEqual([4, 6]);
  // Nothing young is on its way then, so the next one goes at once.
  await pass(10);
  await tap(7);
  expect(asked()).toEqual([4, 6, 7]);
});

test("an earlier tap that was saved without an answer", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  line.sent[0].arrive();
  await tap(6);
  // A read shows that the server is past it.
  await pass(3.1);
  expect(asked()).toEqual([4, 6]);
  await line.sent[1].answer();
  await pass(3.1);
  isAt(6);
  expect(at.pots[0].step).toBe(6);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
  await line.sent[0].answer();
  isAt(6);
});

test("a lost connection after an earlier tap was saved", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  line.sent[0].arrive();
  await line.sent[0].lose();
  expect(asked()).toEqual([4, 6]);
  line.holds = false;
  await line.sent[1].answer();
  await pass(0.1);
  isAt(6);
  expect(asked()).toEqual([4, 6, 6]);
  expect(at.pots[0].step).toBe(6);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("back to a step while the first request is saved without an answer", async () => {
  const { at, line } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(3);
  line.sent[0].arrive();
  await line.sent[0].lose();
  line.holds = false;
  await line.sent[1].answer();
  await pass(0.1);
  isAt(3);
  expect(at.pots[0].step).toBe(3);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("a refusal drops the tap that waits", async () => {
  const { at, line, asked, go } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  go(5);
  await line.sent[0].answer();
  await pass(0.1);
  isAt(5);
  expect(row(6)).toHaveTextContent(ELSEWHERE);
  await pass(20);
  expect(asked()).toEqual([4]);
  expect(at.pots[0].step).toBe(5);
});

test("any other refusal drops the tap that waits", async () => {
  const answers: Array<(reply: unknown) => void> = [];
  const { asked } = stove({
    routes: {
      "POST /cook-sessions/c1/move": () =>
        new Promise((resolve) => answers.push(resolve)),
    },
  });
  await openPage();
  await tap(4);
  await tap(6);
  answers[0](refuse(422, "Move only to a step of this cook session"));
  await pass(0.1);
  isAt(3);
  expect(row(6)).toHaveTextContent("Move only to a step of this cook session.");
  await pass(20);
  expect(answers).toHaveLength(1);
  expect(asked()).toEqual([]);
  // The next tap takes the words away.
  await tap(5);
  expect(page()).not.toHaveTextContent("Move only to");
});

test("a read shows the place of someone else first", async () => {
  const { line, asked, go } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  go(5);
  await pass(3.1);
  isAt(5);
  expect(row(6)).toHaveTextContent(ELSEWHERE);
  await line.sent[0].answer();
  await pass(20);
  isAt(5);
  expect(asked()).toEqual([4]);
  expect(screen.getAllByText(ELSEWHERE)).toHaveLength(1);
});

test("a timer of someone else is no other place", async () => {
  const { at, line, asked, touch } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  line.holds = false;
  touch();
  await pass(3.1);
  isAt(6);
  await line.sent[0].answer();
  await pass(0.1);
  isAt(6);
  expect(at.pots[0].step).toBe(6);
  expect(asked().filter((step) => step === 4)).toHaveLength(1);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("ten seconds without an answer", async () => {
  const { line } = stove();
  line.holds = true;
  await openPage();
  await tap(4, 6);
  await tap(6, 9);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
  await pass(1.1);
  expect(row(6)).toHaveTextContent(NOT_SAVED);
  isAt(6);
  await line.sent[1].answer();
  await pass(0.1);
  isAt(6);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
});

test("said once", async () => {
  const { line, go } = stove();
  line.holds = true;
  await openPage();
  await tap(6);
  // The place for it is there before the words are.
  const status = within(row(6)).getByRole("status");
  expect(status).toBeEmptyDOMElement();
  await pass(10);
  expect(status).toHaveTextContent(NOT_SAVED);
  expect(screen.getAllByText(NOT_SAVED)).toHaveLength(1);
  expect(row(6)).toHaveTextContent("Current step.");
  go(5);
  await line.sent[0].answer();
  await pass(0.1);
  expect(status).toHaveTextContent(ELSEWHERE);
  expect(screen.getAllByText(ELSEWHERE)).toHaveLength(1);
  for (let step = 1; step <= 8; step++)
    expect(
      within(row(step)).getByRole("button", { name: "Go to step " + step }),
    ).toBeEnabled();
});

test("a read that shows the step says nothing", async () => {
  const { line, go } = stove();
  line.holds = true;
  await openPage();
  await tap(6);
  line.sent[0].arrive();
  await pass(12);
  isAt(6);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
  // From then on the page follows the server, also without that answer.
  go(7);
  await pass(3.1);
  isAt(7);
});

test("a read takes the words away", async () => {
  const { line } = stove();
  line.holds = true;
  await openPage();
  await tap(6, 10.1);
  expect(row(6)).toHaveTextContent(NOT_SAVED);
  line.sent[0].arrive();
  await pass(3.1);
  isAt(6);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
});

test("the same step again is the same request", async () => {
  const made = stove();
  const { at, line, asked } = made;
  line.holds = true;
  await openPage();
  await tap(6, 10.1);
  await tap(6);
  expect(asked()).toEqual([6, 6]);
  expect(bodies(made)[1]).toEqual(bodies(made)[0]);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
  await line.sent[0].answer();
  await line.sent[1].answer();
  await pass(3.1);
  isAt(6);
  expect(at.version).toBe(11);
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("a double tap", async () => {
  const { line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(6);
  await tap(6);
  expect(asked()).toEqual([6]);
  await tap(7);
  await tap(7);
  await line.sent[0].answer();
  await pass(0.1);
  expect(asked()).toEqual([6, 7]);
  // Nor does one on the step that the server has.
  await line.sent[1].answer();
  await pass(0.1);
  await tap(7);
  expect(asked()).toEqual([6, 7]);
});

test("an old request that arrives late", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  await pass(10);
  expect(asked()).toEqual([4, 6]);
  await line.sent[1].answer();
  await line.sent[0].answer();
  await pass(3.1);
  isAt(6);
  expect(at.pots[0].step).toBe(6);
  expect(asked()).toEqual([4, 6]);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("a step that was left and tapped again", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  await tap(4);
  await line.sent[0].answer();
  await pass(0.1);
  expect(asked()).toEqual([4, 4]);
  await line.sent[1].answer();
  await pass(0.1);
  isAt(4);
  expect(at.pots[0].step).toBe(4);
});

test("a lost request, with and without a read", async () => {
  let offline = false;
  const made = stove({
    routes: {
      "GET /cook-sessions": () => {
        if (offline) throw new TypeError("Failed to fetch");
        return {
          cook_sessions: made.world.cooks,
          read_at: new Date().toISOString(),
        };
      },
    },
  });
  const { line } = made;
  line.holds = true;
  await openPage();
  offline = true;
  await tap(6);
  await line.sent[0].lose();
  await pass(0.1);
  // Nobody knows better, so it stays with its question.
  isAt(6);
  expect(row(6)).toHaveTextContent(QUESTION);
  expect(screen.getAllByText(new RegExp(QUESTION))).toHaveLength(1);
  await tap(6);
  expect(bodies(made)[1]).toEqual(bodies(made)[0]);
  offline = false;
  await line.sent[1].lose();
  await pass(0.1);
  isAt(3);
  expect(page()).toHaveTextContent(QUESTION);
  await tap(6);
  expect(bodies(made)[2]).toEqual(bodies(made)[0]);
  await line.sent[2].answer();
  await pass(0.1);
  isAt(6);
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("amounts in the card at other servings", async () => {
  const written = [
    {
      ...{ start: 8, end: 16, ingredient_id: "garlic", as_written: false },
      amount: { value: "3", unit: "cloves" },
    },
  ];
  const recipe = curryRecipe();
  recipe.step_details = detailsOf(curryDocument()).map((each) =>
    each.step_id === "step5" ? { ...each, written_amounts: written } : each,
  ) as never;
  const { line } = stove({
    recipe,
    pots: [{ scope_id: "curry", step: 3, over: { scale: "2" } }],
  });
  line.holds = true;
  await openPage(recipe);
  // The page goes on to other servings, whose amounts are not those of the cook.
  fireEvent.click(screen.getByRole("button", { name: "More servings" }));
  await pass(0.5);
  await tap(5);
  const now = panel()!;
  expect(now).toHaveTextContent("Stir in 3 cloves");
  expect(now).toHaveTextContent("not scaled");
  expect(
    within(now).getByRole("button", { name: /1 minute/ }),
  ).toBeInTheDocument();
});

const earlier = () => {
  const document = curryDocument();
  return {
    ...document,
    engineering: null,
    steps: document.steps
      .filter(({ id }) => id !== "step2")
      .map((step) =>
        step.id === "step4" ? { ...step, text: "Fry the onion." } : step,
      ),
  };
};
const old = {
  documents: { curry: earlier() },
  pots: [{ scope_id: "curry", step: 3, over: { revision_id: "rev0" } }],
};

test("a step of an earlier recipe", async () => {
  const { line } = stove(old);
  line.holds = true;
  await openPage();
  await tap(4);
  expect(panel()).toHaveTextContent("Step 3 of 7");
  expect(panel()).toHaveTextContent("Fry the onion.");
  expect(panel()).not.toHaveTextContent("8 minutes");
  expect(row(1)).toHaveTextContent("✓ Done");
  expect(row(2)).not.toHaveTextContent("✓ Done");
});

test("an earlier recipe that is still loading", async () => {
  const { line } = stove({
    ...old,
    routes: { "GET /cook-sessions/c1": () => new Promise(() => undefined) },
  });
  line.holds = true;
  await openPage();
  await pass(3);
  await tap(1);
  expect(row(1)).toHaveAttribute("aria-current", "step");
  expect(panel()).toHaveTextContent("Loading the words of this step…");
  expect(panel()).not.toHaveTextContent("chicken");
  expect(within(panel()!).queryByRole("button", { name: /timer/ })).toBeNull();
});

const two = [
  { scope_id: "one", step: 3 },
  { scope_id: "two", step: 2 },
];
test("the next pot of the same soup", async () => {
  const { line, at, show } = stove({ pots: two });
  line.holds = true;
  await openPage();
  await tap(6);
  isAt(6);
  // The panel shows both, and only the first has moved.
  expect(panel()).toHaveTextContent("Step 2 of 8");
  at.pots[0] = { ...at.pots[0], over: { recorded: true, current_step: null } };
  at.version++;
  show();
  await pass(3.1);
  isAt(2);
  await pass(10);
  isAt(2);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
});

test("a time and then a step", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await time("8 minutes");
  isAt(4);
  await tap(5);
  isAt(5);
  expect(asked()).toEqual([4]);
  await line.sent[0].answer();
  await pass(0.1);
  isAt(5);
  expect(asked()).toEqual([4, 5]);
  await line.sent[1].answer();
  await pass(0.1);
  isAt(5);
  expect(at.pots[0].step).toBe(5);
  expect(at.timers).toHaveLength(1);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
  expect(bar()).toBeInTheDocument();
});

test("a step and then a time", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await time("25-30 minutes");
  isAt(6);
  expect(asked()).toEqual([4, 6]);
  // The timer overtakes the step.
  await line.sent[1].answer();
  await line.sent[0].answer();
  await pass(3.1);
  isAt(6);
  expect(at.pots[0].step).toBe(6);
  expect(at.timers).toHaveLength(1);
  expect(asked()).toEqual([4, 6]);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("the page is left and opened again", async () => {
  const { line, at, asked } = stove();
  line.holds = true;
  render(
    around(
      <>
        {recipePage({ recipe: curryRecipe() })}
        <Link to="/stock">Away</Link>
      </>,
    ),
  );
  await pass(0.1);
  await tap(4);
  await tap(6);
  fireEvent.click(screen.getByRole("link", { name: "Away" }));
  await pass(1);
  expect(screen.getByText("Another page")).toBeInTheDocument();
  await line.sent[0].answer();
  await pass(0.1);
  expect(asked()).toEqual([4, 6]);
  fireEvent.click(within(bar()!).getByRole("link", { name: /Curry/ }));
  await pass(0.1);
  isAt(6);
  await line.sent[1].answer();
  await pass(0.1);
  isAt(6);
  expect(at.pots[0].step).toBe(6);
});

test("a cook that ends while a tap waits", async () => {
  const { line, asked, end, world } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  end();
  await pass(3.1);
  expect(panel()).toBeNull();
  expect(page()).toHaveTextContent("This cook has ended.");
  await line.sent[0].answer();
  await pass(15);
  expect(asked()).toEqual([4]);
  // An Undo makes a new one of it.
  world.cooks = [listedCook({ id: "c2", parts: [partAt(curryDocument(), 5)] })];
  await pass(3.1);
  isAt(5);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
});

test("a reload while a tap waits", async () => {
  const { line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  cleanup();
  await openPage();
  isAt(3);
  expect(page()).toHaveTextContent("Press the step again to make sure");
  expect(asked()).toEqual([4]);
  await tap(6);
  await line.sent[1].answer();
  await pass(0.1);
  isAt(6);
  expect(page()).not.toHaveTextContent(QUESTION);
});

/** Taps for two dishes of one cook, as the page of each sends them. */
function Dishes({ scope }: { scope?: string }) {
  const { move, startTimer, left, taps, said } = useCooking();
  const steps = curryDocument().steps.map(({ id }) => id!);
  const to = (dish: string, step: number) => (
    <button
      onClick={() =>
        move(
          dish,
          "c1",
          { scope_id: scope ?? dish, step_id: "step" + step },
          steps.slice(0, step - 1),
        )
      }
    >{`${dish} ${step}`}</button>
  );
  return (
    <>
      {to("one", 4)}
      {to("one", 6)}
      {to("two", 5)}
      <button onClick={() => left("one")}>leave</button>
      <button
        onClick={() =>
          void startTimer(
            "two",
            "c1",
            { label: "Heat", duration_seconds: 60, step_id: "step4" },
            { scope_id: "two", step_id: "step4" },
            steps.slice(0, 3),
          )
        }
      >
        two time
      </button>
      <output>
        {taps
          .map(({ step }) => `${step.scope_id} ${step.step_id}`)
          .concat(Object.values(said).filter(Boolean))
          .join(", ")}
      </output>
    </>
  );
}
const dish = async (name: string, seconds = 0.1) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(seconds);
};

test("two dishes of one cook", async () => {
  const { at, line, asked } = stove({ pots: two });
  line.holds = true;
  render(around(<Dishes />));
  await pass(0.1);
  await dish("one 4");
  await dish("one 6");
  await dish("two 5");
  const shown = screen.getByRole("status");
  expect(shown).toHaveTextContent("one step6, two step5");
  // Neither waits longer than ten seconds for the other.
  expect(asked()).toEqual([4]);
  await pass(10);
  expect(asked()).toEqual([4, 6, 5]);
  line.sent[1].arrive();
  line.holds = false;
  await line.sent[2].answer();
  await pass(0.1);
  await line.sent[1].answer();
  await line.sent[0].answer();
  await pass(3.1);
  expect(at.pots.map(({ step }) => step)).toEqual([6, 5]);
  expect(shown).toBeEmptyDOMElement();
});

test("the other dish is saved in between", async () => {
  const { at, line, asked } = stove({ pots: two });
  line.holds = true;
  render(around(<Dishes />));
  await pass(0.1);
  await dish("one 4");
  line.sent[0].arrive();
  await dish("one 6");
  await dish("two time");
  line.holds = false;
  await line.sent[1].answer();
  await pass(11);
  expect(asked().slice(0, 3)).toEqual([4, 4, 6]);
  expect(at.pots.map(({ step }) => step)).toEqual([6, 4]);
  expect(screen.getByRole("status")).not.toHaveTextContent(ELSEWHERE);
});

test("a timer of the other dish explains no change of this one", async () => {
  const { at, line, asked, go } = stove({ pots: two });
  line.holds = true;
  render(around(<Dishes />));
  await pass(0.1);
  await dish("one 4");
  await dish("two time");
  await line.sent[1].answer();
  go(5, "one");
  line.holds = false;
  await line.sent[0].answer();
  await pass(0.1);
  expect(asked()).toEqual([4, 4]);
  expect(at.pots.map(({ step }) => step)).toEqual([5, 4]);
  expect(screen.getByRole("status")).toHaveTextContent(ELSEWHERE);
});

test("a refusal for one dish leaves the tap for the other", async () => {
  const { at, line, asked, go } = stove({ pots: two });
  line.holds = true;
  render(around(<Dishes />));
  await pass(0.1);
  await dish("one 4");
  go(7, "one");
  await pass(3.1);
  await dish("two 5");
  line.holds = false;
  await line.sent[0].answer();
  await pass(0.1);
  expect(asked()).toEqual([4, 5]);
  expect(at.pots.map(({ step }) => step)).toEqual([7, 5]);
  expect(screen.getByRole("status")).toHaveTextContent(ELSEWHERE);
});

test("a late answer on another recipe and after signing out", async () => {
  const { line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  // Another person signs in, in the same tab.
  cleanup();
  sessionStorage.setItem("platform-token", "bob");
  await openPage();
  isAt(3);
  await line.sent[0].answer();
  await pass(20);
  expect(asked()).toEqual([4]);
  isAt(4);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(page()).not.toHaveTextContent(NOT_SAVED);
});

test("a time without an answer", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await time("25-30 minutes", 10.1);
  isAt(6);
  expect(row(6)).toHaveTextContent(NOT_SAVED);
  // The step alone can be made without starting the timer twice.
  await tap(6);
  expect(asked()).toEqual([6, 6]);
  expect(line.sent[1].body.label).toBeUndefined();
  await line.sent[1].answer();
  await line.sent[0].answer();
  await pass(3.1);
  isAt(6);
  expect(at.timers).toHaveLength(1);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

/** A timer that rings for step 4, the current one. The server hears Stop, and the page no answer. */
const ringing = () => {
  const made = stove({
    pots: [{ scope_id: "curry", step: 4 }],
    routes: {
      "POST /cook-sessions/c1/timers/t9/acknowledge": () => {
        made.at.timers = [];
        made.go(5);
        return new Promise(() => undefined);
      },
    },
  });
  made.at.timers = [
    timerOf({
      ...{ id: "t9", status: "overdue" },
      deadline_at: new Date(NOON - 1000).toISOString(),
      step: { scope_id: "curry", step_id: "step4" },
    }),
  ];
  made.show();
  return made;
};
test.each([6, 2])("a timer is stopped before step %i is tapped", async (to) => {
  const { at, line } = ringing();
  await openPage();
  await pass(1);
  fireEvent.click(within(bar()!).getByRole("button", { name: /^Stop/ }));
  await tap(to);
  await pass(4);
  isAt(to);
  expect(at.pots[0].step).toBe(to);
  expect(line.sent.length).toBeLessThanOrEqual(2);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("someone else goes back to a step that was tapped earlier", async () => {
  const { at, line, asked, go } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(6);
  await line.sent[0].answer();
  await tap(8);
  await line.sent[1].answer();
  expect(asked()).toEqual([4, 6, 8]);
  go(4);
  line.holds = false;
  await line.sent[2].answer();
  await pass(4);
  isAt(4);
  expect(asked()).toEqual([4, 6, 8]);
  expect(at.pots[0].step).toBe(4);
  expect(row(8)).toHaveTextContent(ELSEWHERE);
});

test("someone else goes back to the step of an earlier time", async () => {
  const { at, line, asked, go } = stove();
  line.holds = true;
  await openPage();
  await time("8 minutes");
  // It arrives, and its answer never comes.
  line.sent[0].arrive();
  await pass(4);
  await tap(6);
  await pass(11);
  await line.sent[1].answer();
  await pass(0.1);
  await tap(8);
  go(4);
  line.holds = false;
  await line.sent[2].answer();
  await pass(4);
  isAt(4);
  expect(asked()).toEqual([4, 6, 8]);
  expect(at.pots[0].step).toBe(4);
});

test("a tap before the list shows the one that was answered", async () => {
  let hangs = false;
  const made = stove({
    routes: {
      "GET /cook-sessions": () =>
        hangs
          ? new Promise(() => undefined)
          : {
              cook_sessions: made.world.cooks,
              read_at: new Date().toISOString(),
            },
    },
  });
  const { line, asked } = made;
  line.holds = true;
  await openPage();
  await tap(4);
  hangs = true;
  await line.sent[0].answer();
  await tap(6);
  expect(asked()).toEqual([4, 6]);
  expect(line.sent[1].body.version).toBe(11);
});

test("a step, a slow time in it and the next step", async () => {
  const { at, line, asked } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await time("8 minutes");
  await line.sent[0].answer();
  await pass(4);
  await tap(5);
  await pass(3);
  expect(asked()).toEqual([4, 4]);
  isAt(5);
  line.holds = false;
  await line.sent[1].answer();
  await pass(4);
  expect(asked()).toEqual([4, 4, 5]);
  isAt(5);
  expect(at.pots[0].step).toBe(5);
  expect(at.timers).toHaveLength(1);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("a time of an earlier step keeps what was done after it", async () => {
  const { at, line, asked } = stove({
    pots: [{ scope_id: "curry", step: 7 }],
  });
  line.holds = true;
  await openPage();
  await time("8 minutes");
  line.sent[0].arrive();
  await tap(8);
  line.holds = false;
  await pass(11);
  expect(asked()[0]).toBe(4);
  isAt(8);
  expect(at.pots[0].step).toBe(8);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("a tap before the list shows the timer that was stopped", async () => {
  const made = stove({
    pots: [{ scope_id: "curry", step: 4 }],
    routes: {
      "POST /cook-sessions/c1/timers/t9/acknowledge": () => {
        const old = made.world.cooks;
        made.at.timers = [];
        made.go(5);
        made.world.cooks = old;
        return made.whole();
      },
    },
  });
  const { at, line } = made;
  at.timers = [
    timerOf({
      ...{ id: "t9", status: "overdue" },
      deadline_at: new Date(NOON - 1000).toISOString(),
      step: { scope_id: "curry", step_id: "step4" },
    }),
  ];
  made.show();
  await openPage();
  await pass(1);
  fireEvent.click(within(bar()!).getByRole("button", { name: /^Stop/ }));
  await pass(0.1);
  await tap(7);
  await pass(1);
  isAt(7);
  expect(line.sent.map(({ body }) => body.version)).toEqual([11]);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("someone else goes back to what a timer without an answer made", async () => {
  const { at, line, asked, go } = ringing();
  await openPage();
  await pass(1);
  fireEvent.click(within(bar()!).getByRole("button", { name: /^Stop/ }));
  await pass(4);
  isAt(5);
  await tap(4);
  await pass(4);
  line.holds = true;
  await tap(8);
  go(5);
  line.holds = false;
  await line.sent[1].answer();
  await pass(4);
  isAt(5);
  expect(asked()).toEqual([4, 8]);
  expect(at.pots[0].step).toBe(5);
  expect(row(8)).toHaveTextContent(ELSEWHERE);
});

test("someone else goes back to what a time without an answer made", async () => {
  const { at, line, asked, go } = stove();
  line.holds = true;
  await openPage();
  await time("8 minutes");
  line.sent[0].arrive();
  await pass(4);
  isAt(4);
  await tap(3);
  await pass(10);
  await line.sent[1].answer();
  await pass(4);
  await tap(8);
  go(4);
  await line.sent[2].answer();
  await pass(4);
  isAt(4);
  expect(asked()).toEqual([4, 3, 8]);
  expect(at.pots[0].step).toBe(4);
  expect(row(8)).toHaveTextContent(ELSEWHERE);
});

test("a saved step whose page was left before the next read", async () => {
  let hangs = false;
  const made = stove({
    routes: {
      "GET /cook-sessions": () => {
        if (hangs) throw new TypeError("Failed to fetch");
        return {
          cook_sessions: made.world.cooks,
          read_at: new Date().toISOString(),
        };
      },
    },
  });
  const { line, asked } = made;
  render(around(<Dishes scope="curry" />));
  await pass(0.1);
  hangs = true;
  await dish("one 4");
  await dish("leave");
  await dish("one 6");
  expect(asked()).toEqual([4, 6]);
  expect(line.sent[1].body.version).toBe(11);
});

test("a step after an answer that comes before the earlier recipe", async () => {
  const { line, at } = stove({
    ...old,
    pots: [{ ...old.pots[0], later: [6] }],
    routes: { "GET /cook-sessions/c1": () => new Promise(() => undefined) },
  });
  line.holds = true;
  await openPage();
  await pass(3);
  await tap(6);
  await tap(1);
  line.holds = false;
  await line.sent[0].answer();
  await pass(1);
  expect(at.pots[0].step).toBe(1);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("someone else goes back while a timer is stopped", async () => {
  const made = stove({
    pots: [{ scope_id: "curry", step: 5 }],
    routes: {
      "POST /cook-sessions/c1/timers/t9/acknowledge": () => {
        made.at.timers = [];
        made.touch();
        return new Promise(() => undefined);
      },
    },
  });
  const { at, line, asked, go } = made;
  at.timers = [
    timerOf({
      ...{ id: "t9", status: "overdue" },
      deadline_at: new Date(NOON - 1000).toISOString(),
      step: { scope_id: "curry", step_id: "step2" },
    }),
  ];
  made.show();
  line.holds = true;
  await openPage();
  await pass(1);
  await tap(7);
  fireEvent.click(within(bar()!).getByRole("button", { name: /^Stop/ }));
  await pass(0.1);
  go(3);
  line.holds = false;
  await line.sent[0].answer();
  await pass(4);
  isAt(3);
  expect(asked()).toEqual([7]);
  expect(at.pots[0].step).toBe(3);
  expect(row(7)).toHaveTextContent(ELSEWHERE);
});

test("a time in the card is refused where it was pressed", async () => {
  const { end } = stove({ pots: [{ scope_id: "curry", step: 4 }] });
  await openPage();
  const press = within(panel()!).getByRole("button", { name: /8 minutes/ });
  end();
  fireEvent.click(press);
  await pass(1);
  const words = "This cook has ended. No timer started.";
  expect(panel()).toBeNull();
  expect(list()).not.toHaveTextContent(words);
  expect(screen.getAllByText(words)).toHaveLength(1);
});

test("an ingredient is ticked while a step is on its way", async () => {
  const { at, line, asked, show } = stove();
  line.holds = true;
  await openPage();
  await tap(6);
  at.checks_version = ++at.version;
  show();
  await pass(4);
  isAt(6);
  line.holds = false;
  await line.sent[0].answer();
  await pass(0.1);
  isAt(6);
  expect(asked()).toEqual([6, 6]);
  expect(at.pots[0].step).toBe(6);
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("someone else moves the other dish", async () => {
  const { at, line, go } = stove({ pots: two });
  line.holds = true;
  render(around(<Dishes />));
  await pass(0.1);
  await dish("two 5");
  go(7, "one");
  line.holds = false;
  await line.sent[0].answer();
  await pass(0.1);
  expect(at.pots.map(({ step }) => step)).toEqual([7, 5]);
  expect(screen.getByRole("status")).not.toHaveTextContent(ELSEWHERE);
});

test("the answer about a timer shows that someone else has moved", async () => {
  const made = stove({
    routes: {
      "POST /cook-sessions/c1/timers/t9/acknowledge": () => {
        made.at.timers = [];
        made.touch();
        return made.whole();
      },
    },
  });
  const { at, line, asked, go } = made;
  at.timers = [
    timerOf({
      ...{ id: "t9", status: "overdue" },
      deadline_at: new Date(NOON - 1000).toISOString(),
      step: { scope_id: "curry", step_id: "step2" },
    }),
  ];
  made.show();
  line.holds = true;
  await openPage();
  await pass(1);
  await tap(4);
  await tap(6);
  go(5);
  fireEvent.click(within(bar()!).getByRole("button", { name: /^Stop/ }));
  await pass(12);
  isAt(5);
  expect(row(6)).toHaveTextContent(ELSEWHERE);
  expect(asked()).toEqual([4]);
  expect(at.pots[0].step).toBe(5);
});

test("a step is saved while the earlier recipe still loads", async () => {
  const { line, at } = stove({
    ...old,
    routes: { "GET /cook-sessions/c1": () => new Promise(() => undefined) },
  });
  line.holds = true;
  await openPage();
  await pass(3);
  await tap(1);
  line.sent[0].arrive();
  await pass(4);
  await line.sent[0].answer();
  await pass(1);
  expect(at.pots[0].step).toBe(1);
  expect(row(1)).toHaveAttribute("aria-current", "step");
  expect(page()).not.toHaveTextContent(ELSEWHERE);
});

test("a reload after a tap back to the step that the server has", async () => {
  const { line, at } = stove();
  line.holds = true;
  await openPage();
  await tap(4);
  await tap(3);
  cleanup();
  await openPage();
  isAt(3);
  expect(page()).toHaveTextContent("Press the step again to make sure");
  // The first one can still arrive.
  line.sent[0].arrive();
  await pass(4);
  expect(at.pots[0].step).toBe(4);
  line.holds = false;
  await tap(3);
  await pass(4);
  isAt(3);
  expect(at.pots[0].step).toBe(3);
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("one read of the cook is lost after someone else has moved", async () => {
  let fails = false;
  const made = stove({
    routes: {
      "GET /cook-sessions/c1": () => {
        if (!fails) return made.whole();
        fails = false;
        throw new TypeError("Failed to fetch");
      },
    },
  });
  made.line.holds = true;
  await openPage();
  await tap(6);
  fails = true;
  made.go(5);
  await pass(4);
  expect(fails).toBe(false);
  await pass(6);
  await pass(1);
  isAt(5);
  expect(row(6)).toHaveTextContent(ELSEWHERE);
});

test("the words stand at the top while the diagram shows", async () => {
  const { line } = stove();
  line.holds = true;
  await openPage();
  await tap(6);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Diagram" }));
  fireEvent.click(screen.getByRole("tab", { name: "Diagram" }));
  await pass(10);
  expect(screen.getByText(NOT_SAVED)).toBeVisible();
  expect(panel()).toHaveTextContent("Step 6 of 8");
});
