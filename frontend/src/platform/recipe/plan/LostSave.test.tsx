import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ComponentChoice } from "../../PlanBatches";
import { lost, refuse, renderPanel } from "../../fakeServer";
import { exact, written } from "../exact";
import { chosen, rebase, type Work } from "./choices";
import {
  openSection,
  pasta,
  picked,
  PLAN,
  planOfWork,
  planServer,
  type FakePlan,
} from "./plan.fixture";
import { useChoices, type Choices } from "./useChoices";

// A Save arrives and its answer is lost. The next read of the plan must not blame another device.

let choices: Choices;
function Host() {
  choices = useChoices(pasta, () => undefined);
  return <p>{choices.latest ? "Another device" : "Nobody else"}</p>;
}
const settle = () =>
  act(() => new Promise<void>((done) => setTimeout(done, 20)));

type Body = {
  operation_id: string;
  version: number;
  component_choices: ComponentChoice[];
};
/** Linked recipes as the server saves them. */
const stored = (choices: ComponentChoice[]) =>
  choices
    .map((each) => ({
      ...each,
      ...(each.extra_amount && {
        extra_amount: written(exact(each.extra_amount)),
      }),
    }))
    .sort((a, b) => (a.path[0] < b.path[0] ? -1 : 1));
/**
 * Saves as the server does: linked recipes by path, amounts in one form, and a key only once.
 * Without `arrives` the first save gets lost on its way.
 */
function server(
  answersLost: number,
  over: Record<string, unknown> = {},
  arrives = true,
) {
  const done = new Map<string, unknown>();
  const kitchen = planServer({
    over,
    routes: {
      ["PUT " + PLAN]: (sent) => {
        const body = sent as Body;
        if (!done.has(body.operation_id)) {
          if (!arrives) {
            arrives = true;
            answersLost--;
            return lost();
          }
          if (body.version !== kitchen.now.version)
            return answersLost-- > 0
              ? lost()
              : refuse(409, { code: "cooking_plan_changed", message: "" });
          kitchen.now = planOfWork(
            { ...body, component_choices: stored(body.component_choices) },
            { ...over, version: kitchen.now.version + 1 },
          );
          done.set(body.operation_id, kitchen.now);
        }
        return done.size && answersLost-- > 0
          ? lost()
          : done.get(body.operation_id);
      },
    },
  });
  return kitchen;
}
const link = (id: string, over: Partial<ComponentChoice>): ComponentChoice => ({
  ...{ path: [id], revision_id: "s1", output_id: "o1", selections: {} },
  ...{ separate: false, measurement_context: "", ...over },
});
const foods = (fat: object, parsley: object = {}) => ({
  selections: {
    fat: { ...picked("butter"), explicit: true, ...fat },
    parsley: { ...picked("parsley"), ...parsley },
  },
});
const butter = foods({});
const oil = foods({ choice_id: "oil" });
const noParsley = foods({}, { included: false, inclusion_explicit: true });
const sauces = {
  choices: [link("b", { separate: true }), link("a", { extra_amount: "50.0" })],
};

const cases: Array<
  [name: string, first: Partial<Work>, since: Partial<Work>, unsaved: boolean]
> = [
  ["nothing", butter, {}, false],
  ["another food", butter, oil, true],
  ["another line", butter, noParsley, true],
  ["a tick", butter, { checked: ["step:fry"] }, true],
  ["nothing, for two linked recipes", sauces, {}, false],
];
test.each(
  cases.flatMap((each) => [1, 2].map((answers) => [answers, ...each] as const)),
)(
  "%i lost answers, and since then changed: %s",
  async (answers, _, first, since, unsaved) => {
    server(answers);
    const { unmount } = renderPanel(<Host />, vi.fn());
    await settle();
    act(() => choices.change(first));
    await act(() => choices.save("1").catch(() => undefined));
    act(() => choices.change(since));
    unmount();
    renderPanel(<Host />, vi.fn());
    await settle();
    expect(screen.getByText("Nobody else")).toBeVisible();
    expect(choices).toMatchObject({ changed: unsaved, unanswered: false });
    expect(choices.work).toMatchObject(since);
    // The next Save goes onto the one that had arrived.
    await act(() => choices.save("1"));
    expect(choices).toMatchObject({ changed: false, saved: { version: 2 } });
    expect(choices.work).toMatchObject(since);
  },
);

test("the plan is read again in the same tab", async () => {
  server(1);
  renderPanel(<Host />, vi.fn());
  await settle();
  act(() => choices.change(butter));
  await act(() => choices.save("1").catch(() => undefined));
  act(() => choices.change(oil));
  await act(() => choices.load());
  await settle();
  expect(screen.getByText("Nobody else")).toBeVisible();
  expect(choices).toMatchObject({ changed: true, unanswered: false });
  expect(choices.work).toMatchObject(oil);
});

/** The sauce of Pasta, for a choice about a linked recipe. */
const uses = [
  {
    ...{ path: ["a"], label: "Sauce", title: "Sauce", batch_id: null },
    ...{ revision_id: "s1", output_id: "o1", flags: [], separate: false },
    ...{ supply: null, amount: "1", unit: "unit" },
  },
];
type Sides = Record<string, Partial<Work>>;
const fats: Sides = {
  "picked for you": { selections: planOfWork().selections },
  butter,
  "olive oil": oil,
};
const links: Sides = {
  "nothing chosen": { choices: [] },
  "make what is missing, 50 extra": {
    choices: [link("a", { extra_amount: "50.0" })],
  },
  "make what is missing, a separate batch": {
    choices: [link("a", { separate: true })],
  },
};
const ticks: Sides = { none: { checked: [] }, one: { checked: ["step:fry"] } };

/** Every way that before, sent, here and there can differ. What was saved before is the first one. */
const combinations = [
  { kind: "butter", sides: fats },
  { kind: "Sauce", sides: links },
  { kind: "a tick", sides: ticks },
].flatMap(({ kind, sides }) => {
  const [before, sent, ...more] = Object.keys(sides);
  const all = [before, sent, ...more];
  return [1, 2].flatMap((answers) =>
    all.flatMap((here) =>
      all.flatMap((there) =>
        (["Keep mine and save", "Take the others"] as const).map(
          (press) => [kind, answers, sent, here, there, press, sides] as const,
        ),
      ),
    ),
  );
});
const ghee = foods({ substitute: "ghee" });
/** What a plan says about the fat, the sauce and the ticks, however the server writes it. */
const said = (plan: FakePlan) => ({
  fat: {
    ...{ explicit: plan.selections.fat.explicit },
    choice_id: plan.selections.fat.choice_id,
  },
  links: ((plan.component_choices ?? []) as ComponentChoice[]).map(
    ({ separate, extra_amount }) => ({ separate, extra_amount }),
  ),
  ticks: plan.checked,
});
/** Another device leaves the parsley out as well, so its plan always differs. */
const phoneOf = (side: Partial<Work>, version = 2) => {
  const { selections = planOfWork().selections, choices = [], ...rest } = side;
  return planOfWork(
    {
      ...rest,
      selections: { ...selections, parsley: noParsley.selections.parsley },
      component_choices: stored(choices),
    },
    { version, uses },
  );
};

test.each(combinations)(
  "%s, %i lost answers: sent “%s”, here “%s”, there “%s”: %s",
  async (kind, answers, sent, here, there, press, sides) => {
    const kitchen = server(answers, { uses });
    const { unmount } = renderPanel(<Host />, vi.fn());
    await settle();
    act(() => choices.change(sides[sent]));
    await act(() => choices.save("1").catch(() => undefined));
    act(() => choices.change(sides[here]));
    unmount();
    kitchen.now = phoneOf(sides[there]);
    // The question is there after another reload too.
    (await openSection()).unmount();
    const { user } = await openSection();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("changed on another device");
    if (here === there || kind === "a tick")
      expect(alert).not.toHaveTextContent(kind + ":");
    else
      expect(alert).toHaveTextContent(`${kind}: ${there} there, ${here} here`);
    await user.click(screen.getByRole("button", { name: press }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    const mine = press === "Keep mine and save";
    await waitFor(() => expect(kitchen.now.version).toBe(mine ? 3 : 2));
    expect(said(kitchen.now)).toEqual(
      said(phoneOf(sides[mine ? here : there])),
    );
    expect(kitchen.now.selections.parsley.included).toBe(false);
  },
);

test.each(
  Object.keys(fats).flatMap((here) =>
    Object.keys(fats).map((there) => [here, there] as const),
  ),
)(
  "a Save that never arrived and is refused now: here “%s”, there “%s”",
  async (here, there) => {
    const kitchen = server(1, { uses }, false);
    const { unmount } = renderPanel(<Host />, vi.fn());
    await settle();
    act(() => choices.change(butter));
    await act(() => choices.save("1").catch(() => undefined));
    act(() => choices.change(fats[here]));
    unmount();
    kitchen.now = phoneOf(fats[there], 1);
    const { user } = await openSection();
    const [before] = Object.keys(fats);
    // It was never saved, so only what differs from the plan before it is mine.
    const both = here !== there && here !== before && there !== before;
    const alert = await screen.findByRole("alert");
    if (both)
      expect(alert).toHaveTextContent(`butter: ${there} there, ${here} here`);
    else expect(alert).not.toHaveTextContent("butter:");
    await user.click(
      screen.getByRole("button", { name: "Keep mine and save" }),
    );
    await waitFor(() => expect(kitchen.now.version).toBe(2));
    expect(said(kitchen.now).fat).toEqual(
      said(phoneOf(fats[here === before ? there : here])).fat,
    );
  },
);

test.each([
  [
    "twice the amount, and then back to the servings",
    foods({ scale_mode: "custom", custom_factor: "2" }),
    foods({ scale_mode: "normal", custom_factor: "2" }),
    foods({}),
  ],
  [
    "no parsley, and then parsley again",
    noParsley,
    foods({}, { included: true, inclusion_explicit: true }),
    foods({}),
  ],
])("nothing is named after %s", async (_, first, since, there) => {
  const kitchen = server(1);
  const { unmount } = renderPanel(<Host />, vi.fn());
  await settle();
  act(() => choices.change(first));
  await act(() => choices.save("1").catch(() => undefined));
  act(() => choices.change(since));
  unmount();
  kitchen.now = planOfWork(there, { version: 2 });
  await openSection();
  const alert = await screen.findByRole("alert");
  expect(within(alert).queryByRole("listitem")).toBeNull();
});

test.each([1, 2])(
  "a third device that saves while the question is open, after %i lost answers",
  async (answers) => {
    const kitchen = server(answers);
    const { unmount } = renderPanel(<Host />, vi.fn());
    await settle();
    act(() => choices.change(oil));
    await act(() => choices.save("1").catch(() => undefined));
    act(() => choices.change(fats["picked for you"]));
    unmount();
    kitchen.now = phoneOf(oil);
    (await openSection()).unmount();
    kitchen.now = phoneOf(ghee, 3);
    const { user } = await openSection();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "butter: ghee there, picked for you here",
    );
    await user.click(
      screen.getByRole("button", { name: "Keep mine and save" }),
    );
    await waitFor(() => expect(kitchen.now.version).toBe(4));
    expect(said(kitchen.now).fat.explicit).toBe(false);
  },
);

test("only a tick since the last save, and olive oil on the phone", async () => {
  const kitchen = server(0);
  const { unmount } = renderPanel(<Host />, vi.fn());
  await settle();
  act(() => choices.change(butter));
  await act(() => choices.save("1"));
  act(() => choices.change({ checked: ["step:fry"] }));
  unmount();
  kitchen.now = planOfWork(oil, { version: 2 });
  const { user } = await openSection();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "No food that you changed since your last save is different there. Every other food is as it is there.",
  );
  await user.click(screen.getByRole("button", { name: "Keep mine and save" }));
  await waitFor(() => expect(kitchen.now.version).toBe(3));
  expect(kitchen.now.selections.fat.choice_id).toBe("oil");
  expect(kitchen.now.checked).toEqual(["step:fry"]);
});

test.each([
  ["saved ghee", planOfWork(ghee, { version: 2 }), {}, "ghee"],
  [
    "saved ghee",
    planOfWork(ghee, { version: 2 }),
    {
      selections: { ...oil.selections, parsley: noParsley.selections.parsley },
    },
    "ghee",
  ],
  ["went back to the recipe", planOfWork(), {}, "picked for you"],
] as const)(
  "Save again in the same tab, after the phone %s",
  async (_, phone, since, there) => {
    const kitchen = server(1);
    renderPanel(<Host />, vi.fn());
    await settle();
    act(() => choices.change(oil));
    await act(() => choices.save("1").catch(() => undefined));
    act(() => choices.change(since));
    kitchen.now = phone;
    // The server repeats its first answer, which is not what is saved now.
    let saved = true;
    await act(async () => void (saved = await choices.save("1")));
    expect(saved).toBe(false);
    expect(choices.unanswered).toBe(false);
    const { selections } = choices.work!;
    expect(choices.saved!.version).toBe(phone.version);
    const { differs } = rebase(
      choices.work!,
      chosen(choices.latest!),
      choices.bases!,
      choices.latest!,
    );
    expect(differs[0]).toEqual({ food: "butter", there, here: "olive oil" });
    act(() => choices.keepMine());
    await act(() => choices.save("1"));
    expect(kitchen.now.version).toBe(phone.version + 1);
    expect(kitchen.now.selections.fat.choice_id).toBe("oil");
    expect(kitchen.now.selections.parsley).toEqual(selections.parsley);
  },
);

test("Go back to the recipe after a lost Save, when the phone has saved since", async () => {
  const kitchen = server(1);
  renderPanel(<Host />, vi.fn());
  await settle();
  act(() => choices.change(oil));
  await act(() => choices.save("1").catch(() => undefined));
  kitchen.now = planOfWork(ghee, { version: 2 });
  let why = "";
  await act(() => choices.clear().catch((e: Error) => void (why = e.message)));
  expect(why).toMatch(/nothing was removed/);
  expect(kitchen.now.version).toBe(2);
  expect(choices.latest!.version).toBe(2);
});
