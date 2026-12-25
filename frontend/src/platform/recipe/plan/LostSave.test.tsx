import { act, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ComponentChoice } from "../../PlanBatches";
import { lost, renderPanel } from "../../fakeServer";
import { exact, written } from "../exact";
import type { Work } from "./choices";
import { pasta, picked, PLAN, planOfWork, planServer } from "./plan.fixture";
import { useChoices, type Choices } from "./useChoices";

// A Save arrives and its answer is lost. The next read of the plan must not blame another device.

let choices: Choices;
function Host() {
  choices = useChoices(pasta, () => undefined);
  return <p>{choices.latest ? "Another device" : "Nobody else"}</p>;
}
const settle = () =>
  act(() => new Promise<void>((done) => setTimeout(done, 20)));

type Body = { operation_id: string; component_choices: ComponentChoice[] };
/** Saves as the server does: linked recipes by path, amounts in one form, and a key only once. */
function server(answersLost: number) {
  const done = new Map<string, unknown>();
  const kitchen = planServer({
    routes: {
      ["PUT " + PLAN]: (sent) => {
        const body = sent as Body;
        if (!done.has(body.operation_id)) {
          const component_choices = body.component_choices
            .map((each) => ({
              ...each,
              ...(each.extra_amount && {
                extra_amount: written(exact(each.extra_amount)),
              }),
            }))
            .sort((a, b) => (a.path[0] < b.path[0] ? -1 : 1));
          kitchen.now = planOfWork(
            { ...body, component_choices },
            { version: kitchen.now.version + 1 },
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

test.each([1, 2])(
  "another device that saved after it is still named, after %i lost answers",
  async (answers) => {
    const kitchen = server(answers);
    const { unmount } = renderPanel(<Host />, vi.fn());
    await settle();
    act(() => choices.change(butter));
    await act(() => choices.save("1").catch(() => undefined));
    act(() => choices.change(oil));
    unmount();
    kitchen.now = planOfWork(noParsley, { version: 2 });
    renderPanel(<Host />, vi.fn());
    await settle();
    expect(screen.getByText("Another device")).toBeVisible();
  },
);
