import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  EquipmentAnswer,
  EquipmentConflict,
  Guidance,
  Part,
  Schedule,
  ScheduledTask,
  ScheduleRequest,
  StoredCookSession,
  TaskProgress,
} from "./cookSessionApi";
import { CookSchedule } from "./cooking/CookSchedule";
import type { Place, Said, TaskAction, useCookSession } from "./useCookSession";

// Before the dinner of these tests. Otherwise the page says that its time has passed.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T21:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

/** A New York time on 1 January 2027, or the UTC instant itself. */
const at = (time: string) =>
  time.includes("T")
    ? time
    : new Date(`2027-01-01T${time}:00-05:00`).toISOString();
/** From here on no time passes by itself. */
function stopTimersAt(time: string) {
  vi.useRealTimers();
  vi.useFakeTimers({ now: new Date(at(time)) });
}

const task = (
  scope_id: string | null,
  label: string,
  [active, passive]: [string | null, string | null],
  start: string | null,
  finish: string | null,
  over: Partial<ScheduledTask> = {},
): ScheduledTask => ({
  id: `${scope_id}:${label}`,
  scope_id,
  kind: scope_id ? "action" : "plating",
  line_id: scope_id && label,
  label,
  cue: null,
  equipment: null,
  temperature: null,
  optional: false,
  depends_on: [],
  active_minutes: active,
  passive_minutes: passive,
  start_at: start && at(start),
  finish_at: finish && at(finish),
  started_at: null,
  completed_at: null,
  behind_minutes: "0",
  reason: null,
  ...over,
});
const untimed = task("salad", "Dress", [null, "0"], null, null, {
  cue: "Until it glistens",
  reason: "no_time",
});
const none = {
  start_at: null,
  finish_at: null,
  latest_start_at: null,
  earliest_finish_at: null,
  late_minutes: null,
  slack_minutes: null,
  outcome: null,
};
/** Ready by 18:30, started at 17:45: potatoes boil while asparagus roasts, then holds. */
const dinner = (over: Partial<Schedule> = {}): Schedule => ({
  version: 2,
  // The server's clock is rarely on a whole minute.
  saved_at: "2027-01-01T22:40:00.250000+00:00",
  from_at: at("17:40"),
  mode: "ready_by",
  ready_by_at: at("18:30"),
  time_zone: "America/New_York",
  plating_minutes: "5",
  equipment_answers: [],
  conflicts: [],
  unclear_task_ids: [],
  takes_turns: [],
  preview_digest: "digest",
  ...none,
  start_at: at("17:45"),
  finish_at: at("18:30"),
  slack_minutes: "5",
  outcome: "met",
  estimate: false,
  dishes: [
    {
      dish_id: "mash",
      ready_at: at("18:25"),
      hold_minutes: "0",
      behind_minutes: "0",
    },
    {
      dish_id: "greens",
      ready_at: at("18:10"),
      hold_minutes: "15",
      behind_minutes: "0",
    },
  ],
  tasks: [
    task("mash", "Mash", ["5", "0"], "18:20", "18:25"),
    task("mash", "Boil", ["5", "30"], "17:45", "18:20", { cue: "Until soft" }),
    task("greens", "Salt", ["0", "0"], "17:50", "17:50"),
    task("greens", "Roast", ["5", "15"], "17:50", "18:10"),
    task(null, "Plating", ["5", "0"], "18:25", "18:30"),
  ],
  ...over,
});
const parts = ["mash", "greens", "salad"].map((id, index) => ({
  scope: {
    scope_id: id,
    dish_id: id,
    batch_id: null,
    recipe_id: "recipe-" + id,
    title: id,
  },
  name: `Dish ${index + 1}: ${id}`,
  plan: { title: id, scale: "1", document: {} },
})) as unknown as Part[];
const names = {
  ...{ mash: "Mash", greens: "Greens", salad: "Salad", rice: "Rice" },
  sauce: "Red sauce for Pasta",
};

const selfPaced = {
  guidance: "self_paced" as Guidance,
  paused: false,
  offset: 0,
  progress: [] as TaskProgress[],
  changeTask: vi.fn(async (..._: [ScheduledTask, TaskAction]) => true),
};
type Guiding = typeof selfPaced;
/** The section as the cook's own page shows it, with this plan and nothing sent. */
function Shown({
  schedule,
  recorded = [],
  behind = false,
  cooked = parts,
  save = async () => true,
  said = null,
  onOpenRecipe = () => undefined,
  ...guiding
}: Partial<Guiding> & {
  schedule: Schedule | null;
  recorded?: string[];
  behind?: boolean;
  cooked?: Part[];
  save?: (asked: ScheduleRequest, at?: Place) => Promise<boolean>;
  said?: Said | null;
  onOpenRecipe?: (id: string) => void;
}) {
  const { guidance, paused, offset, progress, changeTask } = {
    ...selfPaced,
    ...guiding,
  };
  const cook = {
    ...{ said, offset, changeTask },
    ...{ session: { schedule }, saveSchedule: save, scheduleBehind: behind },
    ...{ news: "", behind: "", unsay: () => undefined },
  };
  const session = {
    ...{ id: "cook", schedule, guidance, task_progress: progress },
    paused_at: paused ? at("17:00") : null,
    cook_records: [{ id: "record", scope_ids: recorded }],
  };
  return (
    <MemoryRouter>
      <CookSchedule
        cook={cook as unknown as ReturnType<typeof useCookSession>}
        session={session as unknown as StoredCookSession}
        parts={cooked}
        names={names}
        headingRef={{ current: null }}
        onOpenRecipe={onOpenRecipe}
        onGone={() => undefined}
      />
    </MemoryRouter>
  );
}
function show(
  schedule: Schedule | null,
  recorded: string[] = [],
  guiding: Partial<Guiding> & { cooked?: Part[] } = {},
) {
  const onOpenRecipe = vi.fn();
  const { container, rerender } = render(
    <Shown {...{ schedule, recorded, onOpenRecipe }} {...guiding} />,
  );
  return { container, rerender, onOpenRecipe };
}
/** Each task as it reads, without its buttons. */
const rows = () =>
  within(screen.getByRole("list", { name: "Tasks in time order" }))
    .getAllByRole("listitem")
    .map((row) =>
      [...row.children]
        .filter((line) => !line.matches("button, [role=group]"))
        .map((line) =>
          (line.matches("div")
            ? [...line.children].map((each) => each.textContent).join(" · ")
            : line.textContent
          ).replace(/\s+/g, " "),
        )
        .filter(Boolean)
        .join(" | "),
    );

test("the dinner shows its dates, lateness and spare time", () => {
  const { container } = show(dinner());
  expect(container).toHaveTextContent(
    "For Friday, January 1, 2027. Saved at 5:40 PM.",
  );
  expect(container).toHaveTextContent(
    "Start at 5:45 PM to be ready at 6:30 PMYou asked for 6:30 PM. That left 5 minutes to spare when this was saved at 5:40 PM.",
  );
  expect(container).not.toHaveTextContent(/late|Estimate/);
});

test("a dish recorded since does not date the start of the rest", () => {
  // The steak was started at 5:10 PM and recorded, and `start_at` still counts it.
  const rest = { start_at: at("17:10"), slack_minutes: null };
  const { container } = show(dinner(rest));
  expect(container).toHaveTextContent(
    "Start at 5:45 PM to be ready at 6:30 PM",
  );
  expect(container).not.toHaveTextContent("5:10 PM");
  const late = show(
    dinner({ ...rest, outcome: "impossible", late_minutes: "5" }),
  );
  expect(late.container).toHaveTextContent(
    "Start at 5:45 PM to be ready at 6:30 PM5 minutes late.",
  );
});

test("a dinner over midnight has a date on every time of the other day", () => {
  const night = "2027-01-02T04:30:00Z";
  const { container } = show(
    dinner({
      ready_by_at: "2027-01-02T05:15:00Z",
      start_at: night,
      finish_at: "2027-01-02T05:15:00Z",
      dishes: [],
      tasks: [
        task("mash", "Boil", ["5", "35"], night, "2027-01-02T05:10:00Z"),
        task(
          null,
          "Plating",
          ["5", "0"],
          "2027-01-02T05:10:00Z",
          "2027-01-02T05:15:00Z",
        ),
      ],
    }),
  );
  expect(container).toHaveTextContent("For Saturday, January 2, 2027");
  expect(container).toHaveTextContent(
    "Start at Fri, Jan 1, 11:30 PM to be ready at 12:15 AM",
  );
  expect(rows()).toEqual([
    "Fri, Jan 1, 11:30 PM to 12:10 AM | Boil · Mash | 5 minutes hands-on, then 35 minutes unattended, from Fri, Jan 1, 11:35 PM",
    "12:10 AM to 12:15 AM | Plating · Every dish | 5 minutes hands-on",
  ]);
});

test("a dinner started now is dated from when its work can start", () => {
  const { container } = show(
    dinner({
      mode: "start_now",
      ready_by_at: null,
      saved_at: "2027-01-02T04:59:40Z",
      from_at: "2027-01-02T05:00:00Z",
      ...none,
      start_at: "2027-01-02T05:00:00Z",
      finish_at: "2027-01-02T05:45:00Z",
      dishes: [],
      tasks: [],
    }),
  );
  expect(container).toHaveTextContent("For Saturday, January 2, 2027.");
});

test("a late dinner says by how much and what it starts from", () => {
  const { container } = show(
    dinner({
      saved_at: "2027-01-01T22:49:20+00:00",
      from_at: at("17:50"),
      start_at: at("17:50"),
      finish_at: at("18:35"),
      late_minutes: "5",
      slack_minutes: null,
      outcome: "impossible",
      tasks: [task("mash", "Boil", ["5", "40"], "17:50", "18:35")],
    }),
  );
  expect(container).toHaveTextContent(
    "Start at 5:50 PM to be ready at 6:35 PM5 minutes late. When this was saved at 5:49 PM, it could not be ready by 6:30 PM. No task was shortened.",
  );
});

test("tasks, holds and unattended time read in words", () => {
  const { rerender } = show(dinner());
  expect(rows()).toEqual([
    "5:45 PM to 6:20 PM | Boil · Mash | 5 minutes hands-on, then 30 minutes unattended, from 5:50 PM | Look for: Until soft | At the same time: Roast for Greens",
    "5:50 PM to 5:50 PM | Salt · Greens | Takes no time",
    "5:50 PM to 6:10 PM | Roast · Greens | 5 minutes hands-on, then 15 minutes unattended, from 5:55 PM | At the same time: Boil for Mash",
    "From 6:10 PM | Ready · Greens | It waits 15 minutes for the others.",
    "6:20 PM to 6:25 PM | Mash · Mash | 5 minutes hands-on",
    "6:25 PM to 6:30 PM | Plating · Every dish | 5 minutes hands-on",
  ]);
  // A finished dish waits for nobody.
  rerender(<Shown schedule={dinner()} recorded={["greens"]} />);
  expect(rows()).toHaveLength(5);
  expect(rows()[2]).toMatch(/^5:50 PM to 6:10 PM · Finished \| Roast/);
});

test("missing times claim nothing firm", () => {
  const today = dinner({
    ...none,
    mode: "start_now",
    ready_by_at: null,
    earliest_finish_at: at("18:25"),
    dishes: [],
    tasks: [
      untimed,
      task("mash", "Boil", ["5", "30"], "17:40", "18:15", {
        reason: "after_untimed_step",
      }),
    ],
  });
  const { container } = show(today);
  expect(container).toHaveTextContent(
    "Not ready before 6:25 PMNo finish can be given, because Dress for Salad has no time.",
  );
  expect(container).not.toHaveTextContent(/Start at|late\.|to spare/);
  expect(rows()).toEqual([
    "Not before 5:40 PM | Boil · Mash | 5 minutes hands-on, then 30 minutes unattended | It comes after a step without a time. It ends not before 6:15 PM. | What goes on at the same time is not known.",
    "No clock time | Dress · Salad | Hands-on time not recorded | Look for: Until it glistens | Its hands-on or unattended minutes are not recorded. | What goes on at the same time is not known.",
  ]);
});

test("an untimed task leaves tomorrow only a latest start, and today a least delay", () => {
  const tasks = dinner().tasks.map((each) => ({
    ...each,
    start_at: null,
    finish_at: null,
  }));
  const { container } = show(
    dinner({
      ...none,
      outcome: "unproven",
      ready_by_at: "2027-01-02T23:30:00Z",
      latest_start_at: "2027-01-02T22:45:00Z",
      dishes: [],
      tasks: [...tasks, untimed],
    }),
  );
  expect(container).toHaveTextContent("For Saturday, January 2, 2027");
  expect(container).toHaveTextContent(
    "Start by 5:45 PM at the latest to be ready by 6:30 PMStart earlier to fit the work without a time. No finish can be given, because Dress for Salad has no time. So no task has a clock time.",
  );
  expect(rows()).toHaveLength(6);
  expect(rows().every((row) => row.startsWith("No clock time | "))).toBe(true);
  expect(container).not.toHaveTextContent(/be ready at|Ready at/);
  cleanup();
  const late = show(
    dinner({
      ...none,
      outcome: "impossible",
      from_at: at("17:50"),
      saved_at: at("17:50"),
      earliest_finish_at: at("18:35"),
      dishes: [],
      tasks: [task("mash", "Boil", ["5", "30"], "17:50", "18:25"), untimed],
    }),
  );
  expect(late.container).toHaveTextContent(
    /Not ready before 6:35 PMNo finish can be given.*At least 5 minutes late\. When this was saved at 5:50 PM, it could not be ready by 6:30 PM/,
  );
  expect(rows()[0]).toMatch(/^5:50 PM to 6:25 PM \| Boil/);
});

test("an estimate never says impossible", () => {
  const { container } = show(
    dinner({
      finish_at: at("18:48"),
      late_minutes: "18",
      slack_minutes: null,
      outcome: "unproven",
      estimate: true,
    }),
  );
  expect(container).toHaveTextContent(
    "18 minutes late. No order found so far is ready by 6:30 PM.",
  );
  expect(container).toHaveTextContent(
    "Estimate. The search for the best order stopped early, so a faster order may exist.",
  );
  expect(container).not.toHaveTextContent("could not be ready");
});

test("repair names the task and opens its recipe", async () => {
  const waits = task("mash", "Serve", ["5", "0"], null, null, {
    reason: "waits",
  });
  const { onOpenRecipe } = show(
    dinner({
      ...none,
      mode: "start_now",
      ready_by_at: null,
      tasks: [untimed, waits],
    }),
  );
  expect(
    screen.getByText(/a change to a recipe helps only the next/),
  ).toBeVisible();
  // Nothing in the recipe of a task that only waits needs repair.
  const repair = screen.getAllByRole("button", { name: /^Open the recipe/ });
  expect(repair).toHaveLength(1);
  expect(repair[0]).toHaveAccessibleName("Open the recipe for Dress for Salad");
  await userEvent.click(repair[0]);
  expect(onOpenRecipe).toHaveBeenCalledWith("recipe-salad");
});

test("another zone and a clock change show the right hours", () => {
  // Neither zone is this device's, whichever it is.
  const first = show(dinner({ time_zone: "Asia/Calcutta" }));
  expect(first.container).toHaveTextContent(
    "For Saturday, January 2, 2027. Saved at 4:10 AM. The times are those of Calcutta.",
  );
  expect(first.container).toHaveTextContent(
    "Start at 4:15 AM to be ready at 5:00 AM",
  );
  expect(first.container).not.toHaveTextContent("Asia/");
  cleanup();
  const { container } = show(
    dinner({
      ready_by_at: "2027-11-07T06:30:00Z",
      start_at: "2027-11-07T05:45:00Z",
      finish_at: "2027-11-07T06:30:00Z",
      dishes: [],
      tasks: [
        task(
          "mash",
          "Boil",
          ["5", "40"],
          "2027-11-07T05:45:00Z",
          "2027-11-07T06:30:00Z",
        ),
      ],
    }),
  );
  expect(container).toHaveTextContent(
    "Start at 1:45 AM EDT to be ready at 1:30 AM EST",
  );
});

test("minutes that are fractions read as minutes and seconds", () => {
  show(
    dinner({
      dishes: [],
      tasks: [
        task(
          "mash",
          "Whisk",
          ["5/2", "1/3"],
          "17:45",
          "2027-01-01T22:47:50.000Z",
        ),
      ],
    }),
  );
  expect(rows()).toEqual([
    "5:45 PM to 5:47:50 PM | Whisk · Mash | 2 minutes 30 seconds hands-on, then 20 seconds unattended, from 5:47:30 PM",
  ]);
});

// Shared equipment

const action = (id: string, equipment?: string, temperature?: string) => ({
  id,
  label: id[0].toUpperCase() + id.slice(1),
  equipment,
  temperature,
});
/** Mash and greens both bake in an oven, and the salad needs a pan. */
const kitchen = [
  [action("bake", "Oven", "180 °C")],
  [action("roast", "Preheated oven", "220 °C"), action("char", "Oven")],
  [action("toast", "Large pan"), action("fry", " large PAN")],
].map((actions, index) => ({
  ...parts[index],
  plan: { title: "", scale: "1", document: { engineering: { actions } } },
})) as unknown as Part[];
const id = (scope: string, line: string) => `${scope}:action:${line}`;
const [bake, roast, char] = [
  id("mash", "bake"),
  id("greens", "roast"),
  id("greens", "char"),
];
const overlap = (over: Partial<EquipmentConflict> = {}): EquipmentConflict => ({
  cause: "temperature",
  task_ids: [bake, roast],
  dish_ids: ["mash", "greens"],
  start_at: at("17:50"),
  finish_at: at("18:10"),
  ...over,
});
const said = (over: Partial<EquipmentAnswer> = {}): EquipmentAnswer => ({
  task_ids: [bake, roast],
  tool: "Oven",
  use: "exclusive",
  temperature: null,
  ...over,
});
function ask(over: Partial<Schedule>, recorded: string[] = []) {
  const save = vi.fn(async (_: ScheduleRequest) => true);
  const props = { cooked: kitchen, recorded, save };
  const view = render(<Shown schedule={dinner(over)} {...props} />);
  const again = (next: Partial<Schedule> | null) =>
    view.rerender(
      <Shown schedule={dinner(next ?? over)} behind={!next} {...props} />,
    );
  return { save, again, user: userEvent.setup() };
}
const equipment = () => screen.getByRole("region", { name: "Tools" });
const saveAnswers = () =>
  screen.getByRole("button", { name: "Save answers and plan again" });
const answersSent = (save: { mock: { calls: ScheduleRequest[][] } }) =>
  save.mock.calls.map(([asked]) => asked.equipment_answers);

test("a conflict quotes both dishes, times and temperatures", () => {
  ask({ conflicts: [overlap()], unclear_task_ids: [char] });
  expect(equipment()).toHaveTextContent(
    "These need an oven at different temperatures at once. Together from 5:50 PM to 6:10 PM.",
  );
  expect(
    within(screen.getByRole("list", { name: "Overlaps" }))
      .getAllByRole("listitem")
      .slice(1)
      .map((row) => row.textContent),
  ).toEqual([
    "Bake · Mash · “Oven” · “180 °C”",
    "Roast · Greens · “Preheated oven” · “220 °C”",
  ]);
});

test.each([
  [
    "unclear_temperature",
    [bake, char],
    /not every temperature is clear.*“Oven” · No temperature recorded/,
  ],
  ["capacity", [bake, roast], /These use an oven at once\./],
  [
    "same_tool",
    [id("salad", "toast"), id("salad", "fry")],
    /These use the same tool at once.*“Large pan”.*“ large PAN”/,
  ],
] as const)("a conflict says why: %s", (cause, task_ids, text) => {
  ask({
    conflicts: [overlap({ cause, task_ids: [...task_ids] })],
    unclear_task_ids: [char],
  });
  expect(equipment()).toHaveTextContent(text);
});

test("an unanswered overlap qualifies the start and finish", () => {
  const oven = { equipment: "Oven" };
  const tasks = [task("mash", "Bake", ["0", "20"], "17:50", "18:10", oven)];
  const { again } = ask({ tasks, conflicts: [overlap()] });
  const holds =
    "The start and the finish hold only if the tasks that need one tool at once fit.";
  const whole = () => screen.getByRole("region", { name: "Finish together" });
  expect(whole()).toHaveTextContent(holds);
  expect(equipment()).toHaveTextContent(
    "One question is open. With your answer the rest is planned again.",
  );
  // Also for a dinner that is late, and in words for one without a finish.
  again({ conflicts: [overlap()], outcome: "impossible", late_minutes: "5" });
  expect(whole()).toHaveTextContent(holds);
  again({
    ...none,
    tasks: [task("mash", "Bake", ["0", "20"], null, null)],
    conflicts: [overlap({ start_at: null, finish_at: null })],
  });
  expect(whole()).toHaveTextContent("This holds only if the tasks");
  expect(equipment()).toHaveTextContent("clock times are not known yet");
  again({ equipment_answers: [said()] });
  expect(equipment()).not.toHaveTextContent("open");
  expect(whole()).not.toHaveTextContent("only if the tasks");
});

test("each task shows its tool, and only some tasks name a tool", () => {
  const uses = { equipment: "Oven", temperature: "180 °C" };
  ask({
    tasks: [
      task("mash", "Bake", ["0", "20"], "17:45", "18:05", uses),
      task("greens", "Char", ["0", null], "17:45", null, {
        id: char,
        equipment: "Oven",
        reason: "no_time",
      }),
      task("salad", "Fry", ["5", "0"], "17:45", "17:50", {
        id: id("salad", "fry"),
        equipment: "Pan",
        reason: "after_untimed_step",
      }),
      task("salad", "Toss", ["5", "0"], "17:50", "17:55"),
      task(null, "Plating", ["5", "0"], "18:25", "18:30"),
    ],
  });
  expect(equipment()).toHaveTextContent(
    "Tools written in different words are not.",
  );
  expect(equipment()).toHaveTextContent(
    "ToolsThe recipes do not say which tools are needed for Toss for Salad, so it may need the oven at the same time as another task.Not compared: Char for Greens (“Oven”), Fry for Salad (“Pan”). Their times are not certain, so check the tool yourself before you start.",
  );
  // Nothing can be read as an oven without clashes.
  expect(equipment()).not.toHaveTextContent(/No two tasks|No question/);
  const text = rows();
  expect(text[0]).toContain("Tool: Oven, 180 °C");
  expect(text[1]).toContain("Tool: Oven");
  expect(text[3]).not.toContain("Tool");
});

test("every task that names no tool is named", () => {
  const labels = ["Boil", "Drain", "Toss", "Stir", "Chop"];
  ask({
    tasks: [
      task("mash", "Bake", ["0", "20"], "17:45", "18:05", {
        equipment: "Oven",
      }),
      ...labels.map((label) =>
        task("salad", label, ["5", "0"], "17:45", "17:50", {
          id: id("salad", label),
        }),
      ),
    ],
  });
  for (const label of labels)
    expect(equipment()).toHaveTextContent(label + " for Salad");
});

test("no recipe names a tool", () => {
  ask({});
  expect(equipment()).toHaveTextContent(
    /^ToolsThe recipes do not say which tools are needed, so two tasks may need the oven at once\.$/,
  );
});

test("every task names a tool", () => {
  const uses = { equipment: "Pot" };
  const tasks = [
    task("mash", "Boil", ["5", "30"], "17:45", "18:20", uses),
    task(null, "Plating", ["5", "0"], "18:25", "18:30"),
  ];
  const { again } = ask({ tasks });
  expect(equipment()).toHaveTextContent(
    "No two tasks need the same tool at once.Only the same words, or two ovens, are compared. Tools written in different words are not.",
  );
  again({ tasks: [tasks[0], { ...tasks[0], id: "x", equipment: null }] });
  expect(equipment()).not.toHaveTextContent("No two tasks");
  // One that is done needs none any more.
  const done = { equipment: null, id: "x", completed_at: at("17:50") };
  again({ tasks: [tasks[0], { ...tasks[0], ...done }] });
  expect(equipment()).toHaveTextContent("No two tasks");
});

test("a conflict is answered, changed and removed", async () => {
  const uses = "for Oven: Bake, Mash and Char, Greens";
  const unclear = overlap({
    cause: "unclear_temperature",
    task_ids: [bake, char],
  });
  const { save, again, user } = ask({
    conflicts: [unclear],
    unclear_task_ids: [char],
  });
  const option = (name: string) =>
    screen.getByRole("radio", { name: `${name} ${uses}` });
  const heat = () =>
    screen.queryByRole("textbox", {
      name: `Temperature where the recipe is unclear, such as 180 °C ${uses}`,
    });
  expect(option("No answer")).toBeChecked();
  await user.click(saveAnswers());
  expect(equipment()).toHaveTextContent("Choose an answer first.");
  expect(save).not.toHaveBeenCalled();

  expect(heat()).toBeNull();
  await user.click(option("Room for all at once"));
  expect(equipment()).not.toHaveTextContent("Choose an answer first.");
  await user.type(heat()!, " 180 °C ");
  await user.click(saveAnswers());
  const room = said({
    task_ids: [bake, char],
    use: "shared",
    temperature: "180 °C",
  });
  expect(answersSent(save)).toEqual([[room]]);

  again({ equipment_answers: [room], unclear_task_ids: [char] });
  expect(screen.getByRole("list", { name: "Other answers" })).toHaveTextContent(
    "Bake · Mash · “Oven” · “180 °C”Char · Greens · “Oven” · No temperature recordedSaved answer: room for all at once, at 180 °C where the recipe is unclear.",
  );
  expect(equipment()).toHaveTextContent(
    "In an oven, tasks whose temperatures do not match still take turns.",
  );
  expect(option("Room for all at once")).toBeChecked();
  await user.click(option("One at a time"));
  expect(equipment()).toHaveTextContent("Your choice below is not saved yet.");
  await user.click(saveAnswers());
  const apart = said({ task_ids: [bake, char] });
  expect(answersSent(save)[1]).toEqual([apart]);

  again({ equipment_answers: [apart], unclear_task_ids: [char] });
  expect(equipment()).not.toHaveTextContent("not saved yet");
  await user.click(option("No answer"));
  await user.click(saveAnswers());
  expect(answersSent(save)[2]).toEqual([]);
});

test("a choice outlives a newer schedule, and a recorded dish is marked", async () => {
  const { save, again, user } = ask({ conflicts: [overlap()] }, ["mash"]);
  expect(equipment()).toHaveTextContent("“180 °C” · Finished");
  await user.click(screen.getByRole("radio", { name: /^One at a time/ }));
  again(null);
  expect(screen.queryByRole("region", { name: "Tools" })).toBeNull();
  const theirs = said({ task_ids: [bake, char], use: "shared" });
  again({ equipment_answers: [theirs] });
  expect(
    screen.getAllByRole("radio", { name: /^One at a time/ })[1],
  ).toBeChecked();
  await user.click(saveAnswers());
  const mine = said({ task_ids: [roast, bake], tool: "Preheated oven" });
  expect(answersSent(save)).toEqual([[theirs, mine]]);
});

test("a choice set back is no choice", async () => {
  const kept = said({ task_ids: [bake, char] });
  const { save, again, user } = ask({
    equipment_answers: [kept],
    conflicts: [overlap()],
  });
  const option = (name: string, line: string) =>
    screen.getByRole("radio", { name: new RegExp(`^${name}.*${line}`) });
  await user.click(option("Room for all at once", "Char"));
  await user.click(option("One at a time", "Char"));
  // Another device changes that answer. Only what the cook chose here is sent with it.
  const theirs = { ...kept, use: "shared" as const };
  again({ equipment_answers: [theirs], conflicts: [overlap()] });
  expect(equipment()).not.toHaveTextContent("not saved yet");
  await user.click(option("One at a time", "Roast"));
  await user.click(saveAnswers());
  expect(answersSent(save)).toEqual([[said(), theirs]]);
});

test("saving without a choice plans nothing again", async () => {
  const unclear = { task_ids: [bake, char], use: "shared" as const };
  const { save, user } = ask({
    equipment_answers: [said(), said(unclear)],
    conflicts: [
      overlap({ cause: "unclear_temperature", task_ids: unclear.task_ids }),
    ],
    unclear_task_ids: [char],
  });
  await user.click(saveAnswers());
  expect(equipment()).toHaveTextContent("Choose an answer first.");
  expect(save).not.toHaveBeenCalled();
});

// Reported progress

const cookNames = (name: string) => screen.queryAllByRole("button", { name });
const reported = (
  task_id: string,
  over: Partial<TaskProgress>,
): TaskProgress => ({
  task_id,
  started_at: null,
  completed_at: null,
  delay_minutes: "0",
  added_active_minutes: "0",
  added_passive_minutes: "0",
  ...over,
});
/** The dinner after the mash was put off by 10 minutes, with the boil going and the salt done. */
const delayed = () => {
  const [mash, boil, salt, roast, plating] = dinner().tasks;
  return dinner({
    saved_at: at("17:50"),
    finish_at: at("18:40"),
    late_minutes: "10",
    slack_minutes: null,
    outcome: "impossible",
    dishes: [
      { ...dinner().dishes[0], ready_at: at("18:35"), behind_minutes: "10" },
      { ...dinner().dishes[1], hold_minutes: "25" },
    ],
    tasks: [
      {
        ...mash,
        start_at: at("18:30"),
        finish_at: at("18:35"),
        behind_minutes: "10",
      },
      { ...boil, started_at: "2027-01-01T22:45:20Z" },
      { ...salt, start_at: null, completed_at: at("17:50") },
      { ...roast },
      {
        ...plating,
        start_at: at("18:35"),
        finish_at: at("18:40"),
        behind_minutes: "10",
      },
    ],
  });
};
const putOff = [
  reported("mash:Mash", { delay_minutes: "10", added_active_minutes: "1/2" }),
];

test("a delay shows the target, the new finish and the task that caused it", () => {
  const { container } = show(delayed(), [], { progress: putOff });
  expect(container).toHaveTextContent(
    "Ready at 6:40 PMThis counts on what is marked as started and done.10 minutes late. When this was saved at 5:50 PM, it could not be ready by 6:30 PM. No task was shortened.",
  );
  expect(
    screen.getByRole("list", { name: "Delayed dishes" }),
  ).toHaveTextContent(/^Mash · 10 minutes later than you planned\.$/);
  expect(rows()).toEqual([
    "5:45 PM to 6:20 PM · Running | Boil · Mash | 5 minutes hands-on, then 30 minutes unattended, from 5:50 PM | Look for: Until soft | At the same time: Roast for Greens",
    "Done at 5:50 PM · Done | Salt · Greens | Takes no time",
    "5:50 PM to 6:10 PM | Roast · Greens | 5 minutes hands-on, then 15 minutes unattended, from 5:55 PM | At the same time: Boil for Mash",
    "From 6:10 PM | Ready · Greens | It waits 25 minutes for the others.",
    "6:30 PM to 6:35 PM | Mash · Mash | 5 minutes hands-on | Delay you reported: 10 minutes later start, 30 seconds more hands-on. | 10 minutes later than you planned.",
    "6:35 PM to 6:40 PM | Plating · Every dish | 5 minutes hands-on | 10 minutes later than you planned.",
  ]);
});

test("a begun plan promises only what is left", () => {
  const boil = task("mash", "Boil", ["5", "30"], "17:45", "18:20", {
    started_at: at("17:45"),
  });
  const met = show(dinner({ slack_minutes: null, tasks: [boil] }));
  expect(met.container).toHaveTextContent(
    "Ready at 6:30 PMThis counts on what is marked as started and done.You asked for 6:30 PM.",
  );
  expect(met.container).not.toHaveTextContent(/Start at|late\.|to spare/);
  cleanup();
  const open = show(
    dinner({
      ...none,
      start_at: at("17:45"),
      outcome: "unproven",
      earliest_finish_at: at("18:30"),
      dishes: [],
      tasks: [
        boil,
        { ...untimed, start_at: at("17:50"), started_at: at("17:50") },
      ],
    }),
  );
  expect(open.container).toHaveTextContent(
    "Not ready before 6:30 PMNo finish can be given, because Dress for Salad has no time.",
  );
  expect(open.container).not.toHaveTextContent(/At least|late\./);
  expect(rows()[1]).toMatch(/^Since 5:50 PM · Running \| Dress/);
  cleanup();
  const over = show(
    dinner({
      finish_at: at("18:33"),
      late_minutes: "3",
      slack_minutes: null,
      outcome: "impossible",
      dishes: [],
      tasks: [{ ...boil, finish_at: at("18:33"), completed_at: at("18:33") }],
    }),
  );
  expect(over.container).toHaveTextContent(
    "Everything is doneIt was ready at 6:33 PM, 3 minutes after the time you asked for.",
  );
  expect(rows()[0]).toMatch(/^5:45 PM to 6:33 PM · Done \| Boil/);
});

test("only guided cooking offers task actions", async () => {
  const user = userEvent.setup();
  show(delayed(), [], { progress: putOff });
  expect(screen.queryByRole("button", { name: /, Mash$/ })).toBeNull();
  cleanup();
  const changeTask = vi.fn(async () => true);
  const guided = { guidance: "guided" as const, changeTask };
  const doneSalt = reported("greens:Salt", { completed_at: at("17:50") });
  const boiling = reported("mash:Boil", { started_at: at("17:45") });
  show(delayed(), [], { ...guided, progress: [...putOff, doneSalt, boiling] });
  const offered = (name: string) =>
    within(screen.getByRole("group", { name }))
      .getAllByRole("button")
      .map((each) => each.getAttribute("aria-label")!.replace(" " + name, ""));
  expect(offered("Mash, Mash")).toEqual([
    "Start",
    "Done",
    "Delay",
    "Undo delay",
  ]);
  expect(offered("Boil, Mash")).toEqual(["Done", "Delay", "Undo start"]);
  expect(offered("Salt, Greens")).toEqual(["Undo done"]);
  expect(offered("Plating, Every dish")).toEqual(["Start", "Done", "Delay"]);
  // A running task cannot start later, only take longer.
  await user.click(cookNames("Delay Boil, Mash")[0]);
  const form = screen.getByRole("form", { name: "Delay Boil, Mash" });
  expect(
    within(form)
      .getAllByRole("textbox")
      .map((each) => (each as HTMLInputElement).labels![0].textContent),
  ).toEqual(["More hands-on time (min)", "More unattended time (min)"]);
  const save = within(form).getByRole("button", { name: /^Save delay/ });
  for (const typed of ["0", "-1", "soon", "10081"]) {
    await user.clear(within(form).getAllByRole("textbox")[0]);
    await user.type(within(form).getAllByRole("textbox")[0], typed);
    await user.click(save);
    expect(
      screen.getByText(/^Give at least one of these in minutes/),
    ).toBeVisible();
  }
  expect(changeTask).not.toHaveBeenCalled();
  await user.clear(within(form).getAllByRole("textbox")[0]);
  await user.type(within(form).getAllByRole("textbox")[1], "2,5");
  await user.click(save);
  expect(changeTask).toHaveBeenCalledWith(
    expect.objectContaining({ id: "mash:Boil" }),
    {
      what: "delay",
      fields: {
        delay_minutes: "0",
        added_active_minutes: "0",
        added_passive_minutes: "2.5",
      },
    },
  );
  await waitFor(() => expect(form).not.toBeInTheDocument());
  expect(cookNames("Done Boil, Mash")[0]).toHaveFocus();
  cleanup();
  // A recorded dish takes no more progress, and without a plan there is nothing to report on.
  show(delayed(), ["mash"], guided);
  expect(screen.queryByRole("group", { name: "Mash, Mash" })).toBeNull();
  expect(offered("Roast, Greens")).toEqual(["Start", "Done", "Delay"]);
  cleanup();
  show(null, [], guided);
  expect(screen.getByText(/^Save a plan first to be guided/)).toBeVisible();
});

test("a task that should have started reads as late", () => {
  stopTimersAt("17:39");
  const late = () => rows().filter((row) => /Due now|Late\./.test(row));
  // This device is 10 minutes behind the server, where it is 17:49.
  const guiding = { guidance: "guided" as const, offset: 600_000 };
  const plan = delayed();
  show(plan, [], guiding);
  expect(late()).toEqual([]);
  act(() => void vi.advanceTimersByTime(60_000));
  expect(late()).toEqual([
    expect.stringMatching(/ \| Roast · .* \| Due now\. It should start\. \|/),
  ]);
  act(() => void vi.advanceTimersByTime(180_000));
  expect(late()).toEqual([
    expect.stringMatching(
      /Roast · .*Late\. It should have started 3 minutes ago/,
    ),
  ]);
  cleanup();
  show(plan, [], { ...guiding, paused: true });
  expect(late()).toEqual([]);
  cleanup();
  show(plan, [], { ...guiding, guidance: "self_paced" });
  expect(late()).toEqual([]);
  vi.useRealTimers();
});

test("a running task past its planned end reads as overdue", () => {
  stopTimersAt("18:09");
  const overdue = () =>
    rows().filter((row) => /Due to end now|Overdue\./.test(row));
  // This device is 10 minutes behind the server, where it is 18:19.
  const guiding = { guidance: "guided" as const, offset: 600_000 };
  show(delayed(), [], guiding);
  expect(overdue()).toEqual([]);
  // It started 20 seconds into its minute, so it is not over at 18:20 yet.
  act(() => void vi.advanceTimersByTime(79_000));
  expect(overdue()).toEqual([]);
  act(() => void vi.advanceTimersByTime(1_000));
  expect(overdue()).toEqual([
    expect.stringMatching(
      / · Running \| Boil · .* \| Due to end now\. It should be done\. \|/,
    ),
  ]);
  act(() => void vi.advanceTimersByTime(180_000));
  expect(overdue()).toEqual([
    expect.stringMatching(
      /Boil · .*Overdue\. It should have ended 3 minutes ago\./,
    ),
  ]);
  cleanup();
  // Planning again takes it to end now. That is not when it should have ended.
  const running = (over: Partial<ScheduledTask>) => {
    const { tasks, ...plan } = delayed();
    return dinner({
      ...plan,
      tasks: tasks.map((each) =>
        each.label === "Boil" ? { ...each, ...over } : each,
      ),
    });
  };
  show(running({ finish_at: at("18:23") }), [], guiding);
  expect(overdue()).toEqual([
    expect.stringMatching(
      /^5:45 PM to 6:23 PM · Running \| Boil .*It should have ended 3 minutes ago\./,
    ),
  ]);
  cleanup();
  // Added minutes are part of the recorded ones, and give it until 18:25.
  show(running({ passive_minutes: "35" }), [], guiding);
  expect(overdue()).toEqual([]);
  cleanup();
  // Nobody knows when a task without a recorded time ends.
  show(
    running({ passive_minutes: null, finish_at: null, reason: "no_time" }),
    [],
    guiding,
  );
  expect(overdue()).toEqual([]);
  cleanup();
  show(running({ completed_at: at("18:23") }), [], guiding);
  expect(overdue()).toEqual([]);
  cleanup();
  show(delayed(), ["mash"], guiding);
  expect(overdue()).toEqual([]);
  cleanup();
  show(delayed(), [], { ...guiding, paused: true });
  expect(overdue()).toEqual([]);
  cleanup();
  show(delayed(), [], { ...guiding, guidance: "self_paced" });
  expect(overdue()).toEqual([]);
  vi.useRealTimers();
});

test("the plan says what it follows", () => {
  const { container } = show(dinner());
  expect(container).toHaveTextContent(
    "Checks and timers change nothing in this plan. Only what is marked as started or done in guided cooking does.",
  );
  cleanup();
  const guided = show(dinner(), [], { guidance: "guided" });
  expect(guided.container).toHaveTextContent(
    "Only what is marked as started or done does.",
  );
});

// What the times promise. Dinner is Rice and Salad, asked for at 17:00 to be ready by 18:30.

const RICE = [
  task("rice", "Boil", ["5", "30"], "17:50", "18:25"),
  task("rice", "Fluff", ["5", "0"], "18:25", "18:30"),
];
const CHOP = task("salad", "Chop", ["10", "0"], "18:15", "18:25");
const DRESS = task("salad", "Dress", [null, null], null, null, {
  reason: "no_time",
});
const two = ["rice", "salad"].map((id) => ({
  ...parts[0],
  scope: { ...parts[0].scope, scope_id: id, dish_id: id, recipe_id: id },
}));
const supper = (over: Partial<Schedule> = {}) =>
  dinner({
    ...{ saved_at: at("17:00"), from_at: at("17:00"), plating_minutes: "0" },
    ...{ start_at: at("17:50"), finish_at: at("18:30"), slack_minutes: "50" },
    dishes: [],
    tasks: [RICE[0], CHOP, RICE[1]],
    ...over,
  });
/** What the page says of the plan at a New York time by the server's clock. */
function saysAt(
  time: string,
  plan: Schedule,
  { finished = [] as string[], paused = false, cooked = two } = {},
) {
  cleanup();
  const { container } = show(plan, finished, {
    // This device can have any clock.
    ...{ paused, cooked, offset: Date.parse(at(time)) - Date.now() },
  });
  return container;
}
const marked = (task: ScheduledTask, start: string, done?: string) => ({
  ...task,
  ...{ start_at: at(start), started_at: at(start) },
  ...(done && { finish_at: at(done), completed_at: at(done) }),
});

test("a start that has passed", () => {
  stopTimersAt("12:00");
  const page = saysAt("17:50", supper());
  const start = "Start at 5:50 PM to be ready at 6:30 PM";
  act(() => void vi.advanceTimersByTime(59_000));
  expect(page).toHaveTextContent(start);
  // It changes by itself.
  act(() => void vi.advanceTimersByTime(1_000));
  expect(page).toHaveTextContent(
    "The start at 5:50 PM has passedNothing is marked as started. 6:30 PM holds only if cooking began then.",
  );
  expect(page).not.toHaveTextContent(/late\.|Start at 5:50/);
  // Boil is marked, and Chop should have started too.
  const boiling = supper({ tasks: [marked(RICE[0], "17:50"), CHOP, RICE[1]] });
  expect(saysAt("18:15", boiling)).toHaveTextContent("Ready at 6:30 PM");
  expect(saysAt("18:16", boiling)).toHaveTextContent("This plan may be behind");
  vi.useRealTimers();
});

test("a finish that has passed", () => {
  const boiled = marked(RICE[0], "17:50", "18:25");
  const words = (tasks: ScheduledTask[]) =>
    saysAt("18:31", supper({ tasks })).textContent;
  for (const tasks of [supper().tasks, [boiled, CHOP, RICE[1]]]) {
    const text = words(tasks);
    expect(text).toContain("The time of this plan has passed");
    expect(text).toContain("It planned to be ready at 6:30 PM");
    expect(text).not.toMatch(/Ready at|be ready at 6:30 PM5|Start at 5/);
  }
  expect(saysAt("18:30", supper())).not.toHaveTextContent(
    "The time of this plan has passed",
  );
  expect(
    words([
      boiled,
      marked(CHOP, "18:15", "18:25"),
      marked(RICE[1], "18:25", "18:29"),
    ]),
  ).toContain("Everything is doneIt was ready at 6:30 PM.");
});

test("planning again says what it leaves out", () => {
  const page = saysAt("18:31", supper());
  expect(page).toHaveTextContent(
    "Plan the rest againThis leaves out only the tasks that are marked and the dishes that are finished. What is checked but not marked is planned again.",
  );
  // Nothing is left to plan.
  const boiled = supper({ tasks: [marked(RICE[0], "17:50", "18:25")] });
  expect(saysAt("18:31", boiled)).not.toHaveTextContent("Plan the rest again");
});

test("a finished dish is still in the plan", () => {
  const page = saysAt("17:40", supper(), { finished: ["salad"] });
  expect(page).toHaveTextContent(
    "Salad is finished, and this plan still counts it.",
  );
  expect(page).toHaveTextContent("Start at 5:50 PM to be ready at 6:30 PM");
  expect(rows()[1]).toMatch(/^6:15 PM to 6:25 PM · Finished \| Chop/);
  // What was to start first is finished, so the rest starts with Chop.
  const rest = saysAt("17:51", supper(), { finished: ["rice"] });
  expect(rest).not.toHaveTextContent(/passed/);
  expect(rest).toHaveTextContent("Start at 6:15 PM to be ready at 6:30 PM");
  expect(saysAt("18:16", supper(), { finished: ["rice"] })).toHaveTextContent(
    "The start at 6:15 PM has passed",
  );
});

test("a task without minutes", () => {
  const now = supper({
    ...{ ...none, mode: "start_now", ready_by_at: null },
    earliest_finish_at: at("18:25"),
    tasks: [...RICE, DRESS],
  });
  const page = saysAt("17:45", now);
  expect(page).toHaveTextContent(
    "Not ready before 6:25 PMNo finish can be given, because Dress for Salad has no time.",
  );
  expect(rows()[2]).toMatch(/^No clock time \| Dress · Salad/);
  expect(page).not.toHaveTextContent("Nothing is marked");
  expect(saysAt("18:24", now)).toHaveTextContent(
    "Nothing is marked as started, and it is later still if cooking did not begin at 5:50 PM.",
  );
});

test("minutes that are known, and no place in the order", () => {
  const tasks = RICE.map((each) => ({
    ...each,
    ...{ start_at: null, finish_at: null, reason: "incomplete_graph" as const },
  }));
  const over = { ...none, latest_start_at: at("17:50") };
  const page = saysAt("17:00", supper({ ...over, tasks: [...tasks, CHOP] }));
  expect(page).toHaveTextContent(
    "Start by 5:50 PM at the latest to be ready by 6:30 PMStart earlier to be sure. No finish can be given, because the recipes do not fully say when Boil for Rice and Fluff for Rice can be done.",
  );
  expect(page).not.toHaveTextContent(/no time/);
  const mixed = saysAt("17:00", supper({ ...over, tasks: [...tasks, DRESS] }));
  expect(mixed).toHaveTextContent(
    "because Dress for Salad has no time, and the recipes do not fully say when Boil for Rice and Fluff for Rice can be done.",
  );
});

test("a dish without steps is named once", () => {
  const salad = task("salad", "Salad", [null, null], null, null, {
    ...{ kind: "recipe", reason: "not_worked_out" },
  });
  const now = supper({
    ...{ ...none, mode: "start_now", ready_by_at: null },
    earliest_finish_at: at("18:25"),
    tasks: [...RICE, salad],
  });
  expect(saysAt("17:45", now)).toHaveTextContent("because Salad has no time.");
  expect(rows()[2]).toMatch(/^No clock time \| Salad \|/);
});

test("steps without a diagram stand for their dish", () => {
  const steps = ["Whisk the oil.", "Toss it."].map((label) =>
    task("salad", label, [null, null], null, null, {
      ...{ kind: "step", reason: "no_time" },
    }),
  );
  const page = saysAt(
    "17:00",
    supper({
      ...{ ...none, latest_start_at: at("17:50") },
      tasks: [{ ...RICE[0], equipment: "Oven" }, RICE[1], ...steps],
    }),
  );
  expect(page).toHaveTextContent("because Salad has no time.");
  expect(equipment()).toHaveTextContent(
    "“Whisk the oil” for Salad and “Toss it” for Salad",
  );
});

test("a step that the diagram leaves out is named itself", () => {
  const serve = task("rice", "Serve it.", [null, null], null, null, {
    ...{ kind: "step", reason: "no_time" },
  });
  const now = supper({
    ...{ ...none, mode: "start_now", ready_by_at: null },
    earliest_finish_at: at("18:30"),
    tasks: [...RICE, serve, CHOP],
  });
  expect(saysAt("17:45", now)).toHaveTextContent(
    "because “Serve it” for Rice has no time.",
  );
});

test("a latest start that has passed", () => {
  const plan = supper({
    ...{ ...none, outcome: "unproven", latest_start_at: at("17:50") },
    tasks: [...RICE, DRESS].map((each) => ({
      ...each,
      ...{ start_at: null, finish_at: null },
    })),
  });
  expect(saysAt("17:50", plan)).toHaveTextContent(
    "Start by 5:50 PM at the latest to be ready by 6:30 PM",
  );
  expect(rows().every((row) => row.startsWith("No clock time"))).toBe(true);
  expect(rows()[0]).toContain("What goes on at the same time is not known.");
  const late = saysAt("17:51", plan);
  expect(late).toHaveTextContent("The latest start, 5:50 PM, has passed");
  expect(late).not.toHaveTextContent("Start by");
});

test("recipes without a diagram", () => {
  const tasks = ["Boil", "Fluff"].map((label) =>
    task("rice", label, [null, null], null, null, { reason: "no_time" }),
  );
  // What is started now has an earliest finish, which is now.
  const now = { mode: "start_now" as const, earliest_finish_at: at("17:00") };
  for (const over of [now, { latest_start_at: at("18:30") }]) {
    const page = saysAt("17:00", supper({ ...none, ...over, tasks }));
    expect(page).toHaveTextContent(
      "No clock timesNo finish can be given, because the recipes do not say how long their tasks take.",
    );
    expect(page).not.toHaveTextContent(/before 5:00|Start by/);
  }
});

test("what the plan counts on", () => {
  const cooked = two.map((part, i) => ({
    ...part,
    plan: { ...part.plan, scale: i ? "2" : "1" },
  }));
  const page = saysAt("17:00", supper(), { cooked });
  expect(page).toHaveTextContent(
    "Hands-on work is planned for one person. Checks and timers change nothing in this plan.",
  );
  expect(page).toHaveTextContent(
    "Salad is cooked at another size than its recipe. The minutes are those of the recipe as written.",
  );
  expect(saysAt("17:00", supper())).not.toHaveTextContent("another size");
});

test("a paused plan calls nothing late", () => {
  const late = supper({
    late_minutes: "80",
    dishes: [{ dish_id: "rice", ready_at: at("18:30"), hold_minutes: "0" }].map(
      (each) => ({ ...each, behind_minutes: "10" }),
    ),
    tasks: [{ ...RICE[0], behind_minutes: "10" }, CHOP, RICE[1]],
  });
  for (const [time, plan] of [
    ["17:55", supper()],
    ["18:40", supper()],
    ["17:00", late],
  ] as const) {
    const page = saysAt(time, plan, { paused: true });
    expect(page).toHaveTextContent(
      "The times are planned again when you press “Resume cooking”.",
    );
    expect(page).toHaveTextContent(
      "Before the pause it was to be ready at 6:30 PM",
    );
    expect(page).not.toHaveTextContent(/passed|\blate|later than|behind/);
  }
});

test("tasks in time order, in words", () => {
  saysAt("17:00", supper({ tasks: [DRESS, RICE[1], CHOP, RICE[0]] }));
  expect(rows().map((row) => row.split(" | ").slice(0, 3))).toEqual([
    [
      "5:50 PM to 6:25 PM",
      "Boil · Rice",
      "5 minutes hands-on, then 30 minutes unattended, from 5:55 PM",
    ],
    ["6:15 PM to 6:25 PM", "Chop · Salad", "10 minutes hands-on"],
    ["6:25 PM to 6:30 PM", "Fluff · Rice", "5 minutes hands-on"],
    [
      "No clock time",
      "Dress · Salad",
      "Hands-on time not recorded, then unattended time not recorded",
    ],
  ]);
});

test("what goes on at the same time", () => {
  saysAt("17:00", supper({ tasks: [...supper().tasks, DRESS] }));
  const beside = rows().map((row) => row.split(" | ").slice(3).join(" | "));
  expect(beside).toEqual([
    "At the same time: Chop for Salad",
    "At the same time: Boil for Rice",
    "",
    expect.stringMatching(/What goes on at the same time is not known\.$/),
  ]);
});

test("two tasks that needed hands at once", () => {
  const boil = { ...marked(RICE[0], "17:45"), finish_at: at("18:20") };
  const chop = { ...marked(CHOP, "17:46"), finish_at: at("17:56") };
  saysAt("17:47", supper({ tasks: [boil, chop, RICE[1]] }));
  expect(rows()[0]).toContain(
    "Hands were needed twice. Chop for Salad needed them at the same time, until 5:50 PM.",
  );
  expect(rows()[1]).toContain(
    "Boil for Rice needed them at the same time, until 5:50 PM.",
  );
  expect(rows()[2]).not.toContain("Hands");
});

// Two bakes of 20 minutes, both by 18:30.
const PIE = task("rice", "Bake", ["0", "20"], "18:10", "18:30", {
  ...{ equipment: "Oven", temperature: "180 °C" },
});
const ROAST = task("salad", "Roast", ["0", "20"], "18:10", "18:30", {
  ...{ equipment: "oven", temperature: "220 °C" },
});
const both = [PIE.id, ROAST.id];

test("two bakes in one oven", () => {
  saysAt(
    "17:00",
    supper({ tasks: [PIE, ROAST], conflicts: [overlap({ task_ids: both })] }),
  );
  expect(rows()[0]).toContain(
    "Needs “Oven” (180 °C) at the same time as Roast for Salad (220 °C), from 6:10 PM to 6:30 PM.",
  );
  expect(rows()[1]).toContain(
    "Needs “oven” (220 °C) at the same time as Bake for Rice (180 °C), from 6:10 PM to 6:30 PM.",
  );
  expect(
    screen.getByText(/^The start and the finish hold only if/),
  ).toBeVisible();
});

test("room for both at two temperatures", () => {
  const tasks = [
    { ...PIE, start_at: at("17:50"), finish_at: at("18:10") },
    ROAST,
  ];
  const plan = (use: EquipmentAnswer["use"]) =>
    supper({
      tasks,
      equipment_answers: [said({ task_ids: both, use })],
      takes_turns: [
        {
          task_ids: both,
          because: use === "shared" ? "temperature" : "answer",
        },
      ],
    });
  const started = plan("shared");
  started.tasks = tasks.map((task) => ({ ...task, started_at: at("17:50") }));
  expect(saysAt("17:51", started)).toHaveTextContent(
    "Their temperatures differ, and more than one of them is started.",
  );
  // What is finished is not going on.
  expect(
    saysAt("17:51", started, { finished: ["salad"] }),
  ).not.toHaveTextContent("more than one of them");
  let page = saysAt("17:00", plan("shared"));
  expect(rows()[0]).toContain(
    "Takes turns with Roast for Salad, because one oven cannot have both temperatures, 180 °C and 220 °C.",
  );
  expect(page).toHaveTextContent(
    "Saved answer: room for all at once. Their temperatures differ, so they still take turns.",
  );
  expect(page).not.toHaveTextContent(/shares? the oven|at the same time as/);
  page = saysAt("17:00", plan("exclusive"));
  expect(rows()[1]).toContain(
    "Takes turns with Bake for Rice for “oven” (220 °C). The saved answer is one at a time.",
  );
  // Room for both that they do use at once.
  saysAt(
    "17:00",
    supper({
      tasks: [PIE, ROAST],
      equipment_answers: [said({ task_ids: both, use: "shared" })],
    }),
  );
  expect(rows()[0]).toContain(
    "from 6:10 PM to 6:30 PM. The saved answer is that there is room for both.",
  );
});

test("one dish", () => {
  const plan = supper({ tasks: RICE });
  const page = saysAt("17:00", plan, { cooked: [two[0]] });
  expect(page).toHaveTextContent("Start at 5:50 PM to be ready at 6:30 PM");
  expect(page).not.toHaveTextContent(/[Ee]ach dish|others|every dish/i);
});

test("only a batch is left", () => {
  const batch = {
    ...parts[0],
    scope: { ...parts[0].scope, scope_id: "sauce", batch_id: "sauce" },
  };
  const stir = task("sauce", "Stir", ["5", "0"], "18:25", "18:30");
  saysAt(
    "17:00",
    supper({
      tasks: [stir],
      dishes: [
        {
          ...{ dish_id: "rice", behind_minutes: "0" },
          ...{ ready_at: at("18:20"), hold_minutes: "10" },
        },
      ],
    }),
    { cooked: [...two, batch], finished: ["rice", "salad"] },
  );
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toContain("Stir · Red sauce for Pasta");
});
