import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type {
  EquipmentAnswer,
  EquipmentConflict,
  Guidance,
  Part,
  Schedule,
  ScheduledTask,
  ScheduleRequest,
  TaskProgress,
} from "./cookSessionApi";
import { SessionSchedule } from "./Timeline";
import type { TaskAction } from "./useCookSession";

/** A New York time on 1 January 2027, or the UTC instant itself. */
const at = (time: string) =>
  time.includes("T")
    ? time
    : new Date(`2027-01-01T${time}:00-05:00`).toISOString();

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
})) as Part[];

const selfPaced = {
  guidance: "self_paced" as Guidance,
  paused: false,
  offset: 0,
  progress: [] as TaskProgress[],
  changeTask: vi.fn(async (..._: [ScheduledTask, TaskAction]) => true),
};
function show(
  schedule: Schedule,
  recorded: string[] = [],
  guiding: Partial<typeof selfPaced> = {},
) {
  const onOpenRecipe = vi.fn();
  const { container } = render(
    <SessionSchedule
      {...selfPaced}
      {...guiding}
      behind={false}
      save={vi.fn()}
      onReload={vi.fn()}
      schedule={schedule}
      parts={parts}
      recorded={new Set(recorded)}
      onOpenRecipe={onOpenRecipe}
    />,
  );
  return { container, onOpenRecipe };
}
const rows = () =>
  within(screen.getByRole("list", { name: "Tasks in time order" }))
    .getAllByRole("listitem")
    .map((row) =>
      [...row.querySelectorAll("p")]
        .map((line) => line.textContent.replace(/\s+/g, " "))
        .join(" | "),
    );

test("the dinner shows its dates, lateness and spare time", () => {
  const { container } = show(dinner());
  expect(container).toHaveTextContent(
    "Times are for Friday, January 1, 2027, in America/New_York time.",
  );
  expect(container).toHaveTextContent(
    "Start at 5:45 PM to be ready at 6:30 PM. 5 minutes to spare when saved at 5:40 PM.",
  );
  expect(container).not.toHaveTextContent(/late|Estimate/);
});

test("a dish recorded since does not date the start of the rest", () => {
  // The steak was started at 5:10 PM and recorded, and `start_at` still counts it.
  const rest = { start_at: at("17:10"), slack_minutes: null };
  const { container } = show(dinner(rest));
  expect(container).toHaveTextContent(
    "Start at 5:45 PM to be ready at 6:30 PM.",
  );
  expect(container).not.toHaveTextContent("5:10 PM");
  const late = show(
    dinner({ ...rest, outcome: "impossible", late_minutes: "5" }),
  );
  expect(late.container).toHaveTextContent(
    "Starting at 5:45 PM, it is ready at 6:30 PM.",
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
  expect(container).toHaveTextContent(
    "Times are for Saturday, January 2, 2027",
  );
  expect(container).toHaveTextContent(
    "Start at Fri, Jan 1, 11:30 PM to be ready at 12:15 AM.",
  );
  expect(rows()).toEqual([
    "Fri, Jan 1, 11:30 PM to 12:10 AM | Boil · Dish 1: mash | 5 minutes hands-on, then 35 minutes unattended. Unattended from Fri, Jan 1, 11:35 PM",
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
  expect(container).toHaveTextContent(
    "Times are for Saturday, January 2, 2027, in America/New_York time.",
  );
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
    "5 minutes late. When saved at 5:49 PM, this could not be ready by 6:30 PM. Starting at 5:50 PM, it is ready at 6:35 PM. No task was shortened.",
  );
});

test("tasks, holds and unattended time read in words", () => {
  show(dinner(), ["greens"]);
  expect(rows()).toEqual([
    "5:45 PM to 6:20 PM | Boil · Dish 1: mash | 5 minutes hands-on, then 30 minutes unattended. Unattended from 5:50 PM | Cue: Until soft",
    "5:50 PM to 5:50 PM | Salt · Dish 2: greens · Recorded | Takes no time",
    "5:50 PM to 6:10 PM | Roast · Dish 2: greens · Recorded | 5 minutes hands-on, then 15 minutes unattended. Unattended from 5:55 PM",
    "From 6:10 PM | Hold · Dish 2: greens · Recorded | Ready. It waits 15 minutes for the others.",
    "6:20 PM to 6:25 PM | Mash · Dish 1: mash | 5 minutes hands-on",
    "6:25 PM to 6:30 PM | Plating · Every dish | 5 minutes hands-on",
  ]);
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
    "No finish can be given, because 1 task could not be timed. Starting at 5:40 PM, it is ready no earlier than 6:25 PM.",
  );
  expect(container).not.toHaveTextContent(/Start at|late|to spare/);
  expect(rows()).toEqual([
    "Not before 5:40 PM | Boil · Dish 1: mash | 5 minutes hands-on, then 30 minutes unattended | It comes after a step without a time. It ends not before 6:15 PM.",
    "No clock time | Dress · Dish 3: salad | Hands-on time not recorded | Cue: Until it glistens | Its hands-on or unattended minutes are not recorded.",
  ]);
});

test("an untimed task leaves tomorrow only a latest start, and today a least delay", () => {
  const tasks = dinner().tasks.map((each) => ({
    ...each,
    start_at: null,
    finish_at: null,
  }));
  const { container, unmount } = render(
    <SessionSchedule
      {...selfPaced}
      behind={false}
      save={vi.fn()}
      onReload={vi.fn()}
      schedule={dinner({
        ...none,
        outcome: "unproven",
        ready_by_at: "2027-01-02T23:30:00Z",
        latest_start_at: "2027-01-02T22:45:00Z",
        dishes: [],
        tasks: [...tasks, untimed],
      })}
      parts={parts}
      recorded={new Set()}
      onOpenRecipe={vi.fn()}
    />,
  );
  expect(container).toHaveTextContent(
    "Times are for Saturday, January 2, 2027",
  );
  expect(container).toHaveTextContent(
    "Start by 5:45 PM at the latest to be ready by 6:30 PM, and earlier to fit the work without a time.",
  );
  expect(rows()).toHaveLength(6);
  expect(rows().every((row) => row.startsWith("No clock time | "))).toBe(true);
  expect(container).not.toHaveTextContent(/Starting at|ready at/);
  unmount();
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
    /At least 5 minutes late\. When saved at 5:50 PM, this could not be ready by 6:30 PM\. No finish can be given/,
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
  const repair = screen.getByRole("region", { name: "Tasks without a time" });
  expect(repair).toHaveTextContent("helps only future cooks");
  expect(repair).toHaveTextContent(
    "Dress · Dish 3: salad · Its hands-on or unattended minutes are not recorded.",
  );
  // Nothing in the recipe of a task that only waits needs repair.
  expect(within(repair).getAllByRole("button")).toHaveLength(1);
  await userEvent.click(
    within(repair).getByRole("button", {
      name: "Open the recipe for Dress in Dish 3: salad",
    }),
  );
  expect(onOpenRecipe).toHaveBeenCalledWith("recipe-salad");
});

test("the words stay true after the save", () => {
  vi.setSystemTime(new Date(at("19:40")));
  const { container } = show(dinner());
  expect(container).toHaveTextContent(
    "5 minutes to spare when saved at 5:40 PM",
  );
  expect(container).toHaveTextContent(
    "It plans everything else that was not recorded when it was saved at 5:40 PM.",
  );
  vi.useRealTimers();
});

test("another zone and a clock change show the right hours", () => {
  // Neither zone is this device's, whichever it is.
  const first = render(
    <SessionSchedule
      {...selfPaced}
      behind={false}
      save={vi.fn()}
      onReload={vi.fn()}
      schedule={dinner({ time_zone: "Asia/Calcutta" })}
      parts={parts}
      recorded={new Set()}
      onOpenRecipe={vi.fn()}
    />,
  );
  expect(first.container).toHaveTextContent(
    "Times are for Saturday, January 2, 2027, in Asia/Calcutta time.",
  );
  expect(first.container).toHaveTextContent(
    "Start at 4:15 AM to be ready at 5:00 AM.",
  );
  first.unmount();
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
    "Start at 1:45 AM EDT to be ready at 1:30 AM EST.",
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
    "5:45 PM to 5:47:50 PM | Whisk · Dish 1: mash | 2 minutes 30 seconds hands-on, then 20 seconds unattended. Unattended from 5:47:30 PM",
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
  const props = {
    ...selfPaced,
    parts: kitchen,
    recorded: new Set(recorded),
    save,
    onReload: vi.fn(),
    onOpenRecipe: vi.fn(),
  };
  const view = render(
    <SessionSchedule schedule={dinner(over)} behind={false} {...props} />,
  );
  const again = (next: Partial<Schedule> | null) =>
    view.rerender(
      <SessionSchedule
        schedule={dinner(next ?? over)}
        behind={!next}
        {...props}
      />,
    );
  return { save, again, user: userEvent.setup() };
}
const equipment = () =>
  screen.getByRole("region", { name: "Shared equipment" });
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
    "Bake · Dish 1: mash · “Oven” · “180 °C”",
    "Roast · Dish 2: greens · “Preheated oven” · “220 °C”",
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
    /These use the same equipment at once.*“Large pan”.*“ large PAN”/,
  ],
] as const)("a conflict says why: %s", (cause, task_ids, text) => {
  ask({
    conflicts: [overlap({ cause, task_ids: [...task_ids] })],
    unclear_task_ids: [char],
  });
  expect(equipment()).toHaveTextContent(text);
});

test("an unanswered overlap qualifies the start and finish", () => {
  const { again } = ask({ conflicts: [overlap()] });
  const open =
    "One overlap is open. With the task times below, the start and finish hold only if these tasks can overlap. Planned again with your answer, tasks can move, and the start and finish may change or stay. You can cook without answering.";
  expect(equipment()).toHaveTextContent(open);
  // Also for a dinner that is late, and in words for one without a finish.
  again({ conflicts: [overlap()], outcome: "impossible", late_minutes: "5" });
  expect(equipment()).toHaveTextContent(open);
  again({ ...none, conflicts: [overlap()] });
  expect(equipment()).toHaveTextContent(
    "The task times below hold only if these tasks can overlap.",
  );
  again({
    ...none,
    tasks: [task("mash", "Bake", ["0", "20"], null, null)],
    conflicts: [overlap({ start_at: null, finish_at: null })],
  });
  expect(equipment()).toHaveTextContent(
    "If these tasks cannot overlap, work may have to start earlier.",
  );
  expect(equipment()).toHaveTextContent("clock times are not known yet");
  again({ equipment_answers: [said()] });
  expect(equipment()).toHaveTextContent(
    "No overlap is open among the tasks that were compared.",
  );
  expect(equipment()).not.toHaveTextContent("hold only if");
});

test("each task shows its equipment, and what was left out of the comparison", () => {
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
    ],
  });
  expect(equipment()).toHaveTextContent(
    "Equipment written in different words is not.",
  );
  // The summary cannot be read as an oven without clashes.
  expect(equipment()).toHaveTextContent(
    "No overlap is open among the tasks that were compared.Not compared: Char in Dish 2: greens (“Oven”), Fry in Dish 3: salad (“Pan”). Their times are not certain, so check the equipment yourself before you start.",
  );
  const text = rows();
  expect(text[0]).toMatch(/Equipment: Oven · 180 °C$/);
  expect(text[1]).toContain(
    "Equipment: Oven. Not compared, because its time is not certain",
  );
  expect(text[2]).toContain("Equipment: Pan. Not compared, because its time");
  expect(text[3]).not.toContain("Equipment");
});

test("a schedule without equipment asks nothing", () => {
  ask({});
  expect(screen.queryByRole("region", { name: "Shared equipment" })).toBeNull();
});

test("a conflict is answered, changed and removed", async () => {
  const uses = "for Oven: Bake in Dish 1: mash, Char in Dish 2: greens";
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
    "Bake · Dish 1: mash · “Oven” · “180 °C”Char · Dish 2: greens · “Oven” · No temperature recordedSaved answer: room for all at once, at 180 °C where the recipe is unclear.",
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
  expect(equipment()).toHaveTextContent("“180 °C” · Recorded");
  await user.click(screen.getByRole("radio", { name: /^One at a time/ }));
  again(null);
  expect(screen.queryByRole("region", { name: "Shared equipment" })).toBeNull();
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
    "You asked for it to be ready by 6:30 PM.10 minutes late. When saved at 5:50 PM, this could not be ready by 6:30 PM. With what is started and done, it is ready at 6:40 PM. No task was shortened.",
  );
  expect(
    screen.getByRole("list", { name: "Delayed dishes" }),
  ).toHaveTextContent(/^Dish 1: mash · 10 minutes later than you planned\.$/);
  expect(rows()).toEqual([
    "5:45 PM to 6:20 PM · Running | Boil · Dish 1: mash | 5 minutes hands-on, then 30 minutes unattended. Unattended from 5:50 PM | Cue: Until soft",
    "Done at 5:50 PM | Salt · Dish 2: greens | Takes no time",
    "5:50 PM to 6:10 PM | Roast · Dish 2: greens | 5 minutes hands-on, then 15 minutes unattended. Unattended from 5:55 PM",
    "From 6:10 PM | Hold · Dish 2: greens | Ready. It waits 25 minutes for the others.",
    "6:30 PM to 6:35 PM | Mash · Dish 1: mash | 5 minutes hands-on | Delay you reported: 10 minutes later start, 30 seconds more hands-on. | 10 minutes later than you planned.",
    "6:35 PM to 6:40 PM | Plating · Every dish | 5 minutes hands-on | 10 minutes later than you planned.",
  ]);
});

test("a begun plan promises only what is left", () => {
  const boil = task("mash", "Boil", ["5", "30"], "17:45", "18:20", {
    started_at: at("17:45"),
  });
  const met = show(dinner({ slack_minutes: null, tasks: [boil] }));
  expect(met.container).toHaveTextContent(
    "ready by 6:30 PM.With what is started and done, it is ready at 6:30 PM.",
  );
  expect(met.container).not.toHaveTextContent(/Start at|late|to spare/);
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
    "because 1 task could not be timed. With what is started and done, it is ready no earlier than 6:30 PM.",
  );
  expect(open.container).not.toHaveTextContent(/At least|late/);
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
    "3 minutes late. Everything is done. It was ready at 6:33 PM.",
  );
  expect(rows()[0]).toMatch(/^5:45 PM to 6:33 PM · Done \| Boil/);
});

test("only guided cooking offers task actions", async () => {
  const user = userEvent.setup();
  show(delayed(), [], { progress: putOff });
  expect(screen.queryByRole("button", { name: /Dish 1: mash$/ })).toBeNull();
  cleanup();
  const changeTask = vi.fn(async () => true);
  const guided = { guidance: "guided" as const, changeTask };
  const doneSalt = reported("greens:Salt", { completed_at: at("17:50") });
  const boiling = reported("mash:Boil", { started_at: at("17:45") });
  show(delayed(), [], { ...guided, progress: [...putOff, doneSalt, boiling] });
  const offered = (name: string) =>
    within(screen.getByRole("group", { name }))
      .getAllByRole("button")
      .map((each) => each.textContent.replace(" " + name, ""));
  expect(offered("Mash, Dish 1: mash")).toEqual([
    "Start",
    "Done",
    "Delay",
    "Undo delay",
  ]);
  expect(offered("Boil, Dish 1: mash")).toEqual([
    "Done",
    "Delay",
    "Undo start",
  ]);
  expect(offered("Salt, Dish 2: greens")).toEqual(["Undo done"]);
  expect(offered("Plating, Every dish")).toEqual(["Start", "Done", "Delay"]);
  // A running task cannot start later, only take longer.
  await user.click(cookNames("Delay Boil, Dish 1: mash")[0]);
  const form = screen.getByRole("form", { name: "Delay Boil, Dish 1: mash" });
  expect(
    within(form)
      .getAllByRole("textbox")
      .map((each) => each.closest("label")!.textContent),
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
  expect(cookNames("Done Boil, Dish 1: mash")[0]).toHaveFocus();
  cleanup();
  // A recorded dish takes no more progress, and without a plan there is nothing to report on.
  show(delayed(), ["mash"], guided);
  expect(
    screen.queryByRole("group", { name: "Mash, Dish 1: mash" }),
  ).toBeNull();
  expect(offered("Roast, Dish 2: greens")).toEqual(["Start", "Done", "Delay"]);
  cleanup();
  render(
    <SessionSchedule
      {...selfPaced}
      {...guided}
      behind={false}
      schedule={null}
      parts={parts}
      recorded={new Set()}
      save={vi.fn()}
      onReload={vi.fn()}
      onOpenRecipe={vi.fn()}
    />,
  );
  expect(
    screen.getByText(/^No schedule. Save one first to be guided/),
  ).toBeVisible();
});

test("a task that should have started reads as late", () => {
  vi.useFakeTimers({ now: new Date(at("17:39")) });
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
  vi.useFakeTimers({ now: new Date(at("18:09")) });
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
    "It follows only the tasks that you mark as started or done in guided cooking, never your checks or timers.",
  );
  cleanup();
  const guided = show(dinner(), [], { guidance: "guided" });
  expect(guided.container).toHaveTextContent(
    "It follows only the tasks that you mark as started or done, never your checks or timers.",
  );
});
