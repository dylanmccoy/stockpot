import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError } from "./api";
import {
  useRecoverableDraft,
  type DraftKind,
  type PendingSave,
} from "./useRecoverableDraft";

type Line = { id: string | null; text: string };
type Note = { id: string; revision: string; lines: Line[] };

const note = (revision: string, ...lines: Line[]): Note => ({
  id: "n",
  revision,
  lines,
});
const line = (id: string | null, text: string): Line => ({ id, text });
const lost = () => Promise.reject(new TypeError("Failed to fetch"));
const refused = (status: number) => () =>
  Promise.reject(new RequestError("Refused", status));

const send =
  vi.fn<(save: PendingSave<Line[]>, saved: Note) => Promise<Note | null>>();
let names = 0;

/** A screen showing one note. Rendering it again is a reload. */
function screen(
  opened?: Note,
  more: Partial<Pick<DraftKind<Note, Line[]>, "shows" | "reread">> = {},
) {
  const { result, unmount } = renderHook(() =>
    useRecoverableDraft<Note, Line[]>({
      scope: (saved) => "note:" + saved.id,
      revision: (saved) => saved.revision,
      value: (saved) => saved.lines,
      prepare: (lines) =>
        lines.map((l) => (l.id ? l : { ...l, id: "temp:" + ++names })),
      adopt: (lines, sent, saved) =>
        lines.map((l) => ({
          ...l,
          id: saved[sent.findIndex((s) => s.id === l.id)]?.id ?? l.id,
        })),
      // Shows which of the three versions reached the merge.
      merge: (lines, latest, base) => [
        line("merged", [lines, latest.lines, base].map(texts).join(" | ")),
      ],
      send,
      ...more,
    }),
  );
  if (opened) act(() => void result.current.open(opened));
  return {
    unmount,
    get now() {
      return result.current;
    },
    change: (...lines: Line[]) => act(() => result.current.change(lines)),
    save: () => act(() => result.current.save()),
    failedSave: () =>
      act(() => expect(result.current.save()).rejects.toThrow()),
  };
}
const texts = (lines: Line[] | null) => (lines ?? []).map((l) => l.text).join();
const copies = () =>
  Object.keys(sessionStorage).filter((key) => key.includes("private-draft"));

beforeEach(() => {
  sessionStorage.setItem("platform-token", "alice");
});
afterEach(() => {
  vi.restoreAllMocks();
  send.mockReset();
  sessionStorage.clear();
});

const saved = note("1", line("a", "Salt"));

it("restores unsaved edits after a reload", () => {
  const first = screen(saved);
  expect(copies()).toEqual([]);
  first.change(line("a", "Pepper"));
  first.unmount();
  const second = screen(saved);
  expect(texts(second.now.value)).toBe("Pepper");
  expect(second.now).toMatchObject({ latest: null, changed: true });
});

it("keeps no copy once the edits are undone", () => {
  const { change } = screen(saved);
  change(line("a", "Pepper"));
  expect(copies()).toHaveLength(1);
  change(line("a", "Salt"));
  expect(copies()).toEqual([]);
});

it("prefers this tab's copy to proposed edits", () => {
  const first = screen(saved);
  first.change(line("a", "Mine"));
  first.unmount();
  const second = screen();
  act(() => void second.now.open(saved, [line("a", "Proposed")]));
  expect(texts(second.now.value)).toBe("Mine");
});

it("keeps proposed edits in this tab from the start", () => {
  const { now } = screen();
  act(() => void now.open(saved, [line("a", "Proposed")]));
  expect(copies()).toHaveLength(1);
});

it("ignores another sign-in's copy", () => {
  screen(saved).change(line("a", "Private"));
  sessionStorage.setItem("platform-token", "bob");
  expect(texts(screen(saved).now.value)).toBe("Salt");
});

it("ignores a copy in a form it does not know", () => {
  sessionStorage.setItem(
    "stockpot.private-draft.note%3An/1",
    JSON.stringify({ owner: "alice", time: 1, value: { document: {} } }),
  );
  expect(texts(screen(saved).now.value)).toBe("Salt");
});

it("says when this tab could not keep the edits, and when it can again", () => {
  const draft = screen(saved);
  expect(draft.now.stored).toBe(true);
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  draft.change(line("a", "Pepper"));
  expect(draft.now.stored).toBe(false);
  expect(texts(draft.now.value)).toBe("Pepper");
  full.mockRestore();
  draft.change(line("a", "Peppers"));
  expect(draft.now.stored).toBe(true);
});

it("a reload goes back to the last edits this tab could keep", () => {
  const draft = screen(saved);
  draft.change(line("a", "Kept"));
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  draft.change(line("a", "Kept and lost"));
  expect(draft.now.stored).toBe(false);
  draft.unmount();
  expect(texts(screen(saved).now.value)).toBe("Kept");
});

it("still repeats a lost save unchanged when this tab cannot store it", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  send.mockImplementationOnce(lost).mockResolvedValueOnce(note("2"));
  await draft.failedSave();
  await draft.save();
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
});

it("a confirmed save leaves the saved record and no copy", async () => {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  const next = note("2", line("a", "Pepper"));
  send.mockResolvedValueOnce(next);
  expect(await draft.save()).toEqual({ saved: next, edited: false });
  expect(draft.now).toMatchObject({
    record: next,
    revision: "2",
    changed: false,
    unconfirmed: false,
  });
  expect(copies()).toEqual([]);
});

it.each([undefined, 401, 408, 429, 500])(
  "repeats the same save after an unsettled failure (%s)",
  async (status) => {
    const draft = screen(saved);
    draft.change(line("a", "Pepper"));
    send
      .mockImplementationOnce(status ? refused(status) : lost)
      .mockResolvedValueOnce(note("2"));
    await draft.failedSave();
    expect(draft.now.unconfirmed).toBe(true);
    await draft.save();
    expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
  },
);

it.each([404, 409, 422])(
  "sends a new save after the server refused one (%i)",
  async (status) => {
    const draft = screen(saved);
    draft.change(line("a", "Pepper"));
    send
      .mockImplementationOnce(refused(status))
      .mockResolvedValueOnce(note("2"));
    await draft.failedSave();
    expect(draft.now).toMatchObject({ unconfirmed: false, changed: true });
    await draft.save();
    expect(send.mock.calls[1][0].id).not.toBe(send.mock.calls[0][0].id);
  },
);

it("edits made after a lost reply keep the names that save was given", async () => {
  const draft = screen(saved);
  draft.change(line("a", "Salt"), line(null, "Oil"));
  const next = note("2", line("a", "Salt"), line("b", "Oil"));
  send.mockImplementationOnce(lost).mockResolvedValueOnce(next);
  await draft.failedSave();
  const [salt, oil] = draft.now.value!;
  draft.change(line(null, "Rice"), { ...oil, text: "Olive oil" }, salt);
  expect(await draft.save()).toEqual({ saved: next, edited: true });
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
  expect(draft.now.latest).toBe(next);
  expect(draft.now.value).toEqual([
    line(expect.stringMatching(/^temp:/) as string, "Rice"),
    line("b", "Olive oil"),
    line("a", "Salt"),
  ]);
  // Later edits wait for a review.
  await draft.failedSave();
  expect(send).toHaveBeenCalledTimes(2);
  // The confirmed save is what they now start from.
  act(() => void draft.now.keep());
  expect(texts(draft.now.value)).toBe(
    "Rice,Olive oil,Salt | Salt,Oil | Salt,Oil",
  );
});

it("later edits that match what was saved need no review", async () => {
  const draft = screen(saved);
  draft.change(line("a", "pepper"));
  // The server tidies what it saves, and the cook typed the tidy form meanwhile.
  const next = note("2", line("a", "Pepper"));
  send.mockImplementationOnce(lost).mockResolvedValueOnce(next);
  await draft.failedSave();
  draft.change(line("a", "Pepper"));
  expect(await draft.save()).toEqual({ saved: next, edited: false });
  expect(draft.now).toMatchObject({ latest: null, changed: false });
});

/** Loses the reply to a save of "Pepper", then closes the page. */
async function loseReply(...later: Line[]) {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  send.mockImplementationOnce(lost);
  await draft.failedSave();
  if (later.length) draft.change(...later);
  draft.unmount();
}

it("a reload settles a save the server had already made", async () => {
  await loseReply();
  const next = note("2", line("a", "Pepper"));
  let answer!: (reply: Note) => void;
  send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const draft = screen(next);
  // No decision can be made about it while the answer is on its way.
  expect(draft.now).toMatchObject({ value: null, record: null, latest: null });
  await draft.failedSave();
  await act(async () => answer(next));
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
  expect(draft.now).toMatchObject({
    latest: null,
    changed: false,
    revision: "2",
  });
  expect(copies()).toEqual([]);
});

it("a reload offers the record when it moved past the settled save", async () => {
  await loseReply();
  const head = note("3", line("a", "Paprika"));
  send.mockResolvedValueOnce(note("2", line("a", "Pepper")));
  const draft = screen();
  await act(async () => draft.now.open(head));
  expect(draft.now).toMatchObject({ latest: head, unconfirmed: false });
  act(() => void draft.now.keep());
  expect(texts(draft.now.value)).toBe("Pepper | Paprika | Pepper");
});

it("a reload offers the record when the save was refused", async () => {
  await loseReply();
  const head = note("2", line("a", "Paprika"));
  send.mockImplementationOnce(refused(409));
  const draft = screen();
  await act(async () => draft.now.open(head));
  expect(draft.now).toMatchObject({ latest: head, unconfirmed: false });
});

it.each([
  ["an unsaved draft", "never sent"],
  ["a save that was refused", "refused"],
  ["a save that was changed and changed back", "settled"],
])(
  "a reload offers no choice when the record reads as %s does",
  async (_, how) => {
    const first = screen(saved);
    first.change(line("a", "Pepper"));
    if (how !== "never sent") {
      send.mockImplementationOnce(lost);
      await first.failedSave();
    }
    first.unmount();
    if (how === "refused") send.mockImplementationOnce(refused(409));
    if (how === "settled")
      send.mockResolvedValueOnce(note("2", line("a", "Pepper")));
    const head = note("4", line("a", "Pepper"));
    const draft = screen();
    await act(async () => draft.now.open(head));
    expect(draft.now).toMatchObject({
      record: head,
      revision: "4",
      latest: null,
      changed: false,
    });
    expect(copies()).toEqual([]);
  },
);

it.each([
  ["only that save", "2", true],
  ["something newer", "3", false],
])(
  "a reload says whether the record it offers is %s",
  async (_, revision, own) => {
    await loseReply(line("a", "Peppers"));
    send.mockResolvedValueOnce(note("2", line("a", "Pepper")));
    const head = note(revision, line("a", own ? "Pepper" : "Paprika"));
    const draft = screen();
    let settled: unknown;
    await act(async () => (settled = await draft.now.open(head)));
    expect(settled).toBe(own);
    expect(draft.now).toMatchObject({ latest: head, changed: true });
  },
);

it("dropping a copy the record caught up with still leaves proposed edits", () => {
  const first = screen(saved);
  first.change(line("a", "Pepper"));
  first.unmount();
  const draft = screen();
  const head = note("2", line("a", "Pepper"));
  act(() => void draft.now.open(head, [line("a", "Proposed")]));
  expect(texts(draft.now.value)).toBe("Proposed");
  expect(draft.now).toMatchObject({ latest: null, revision: "2" });
  expect(copies()).toEqual([expect.stringMatching(/\/2$/)]);
});

it("later edits go out when the save they followed turns out refused", async () => {
  const draft = screen(saved);
  draft.change(line("a", "Bad"));
  send.mockImplementationOnce(lost);
  await draft.failedSave();
  draft.change(line("a", "Good"));
  const next = note("2", line("a", "Good"));
  send.mockImplementationOnce(refused(422)).mockResolvedValueOnce(next);
  expect(await draft.save()).toEqual({ saved: next, edited: false });
  expect(send.mock.calls.map(([save]) => texts(save.value))).toEqual([
    "Bad",
    "Bad",
    "Good",
  ]);
  expect(send.mock.calls[2][0].id).not.toBe(send.mock.calls[1][0].id);
});

it("a reload that cannot settle the save tries again on the next one", async () => {
  await loseReply();
  const next = note("2", line("a", "Pepper"));
  send.mockImplementationOnce(lost).mockResolvedValueOnce(next);
  const offline = screen();
  await act(() =>
    expect(offline.now.open(next)).rejects.toThrow("Failed to fetch"),
  );
  // Nobody knows yet whose the newer one is, so it is not shown as someone else's.
  expect(offline.now).toMatchObject({ latest: null, unconfirmed: true });
  offline.unmount();
  const online = screen();
  await act(async () => online.now.open(next));
  expect(online.now).toMatchObject({ latest: null, changed: false });
  expect(new Set(send.mock.calls.map(([save]) => save.id)).size).toBe(1);
});

/** A reload finds a newer record, and the repeat of the unconfirmed save is lost too. */
async function loseItAgain(newest: Note, more?: Parameters<typeof screen>[1]) {
  await loseReply();
  send.mockImplementationOnce(lost);
  const draft = screen(undefined, more);
  await act(() => expect(draft.now.open(newest)).rejects.toThrow());
  expect(draft.now).toMatchObject({ latest: null, unconfirmed: true });
  return draft;
}
const own = note("2", line("a", "Pepper"));

it("a second lost answer makes no conflict of the cook's own save", async () => {
  const draft = await loseItAgain(own);
  send.mockResolvedValueOnce(own);
  expect(await draft.save()).toEqual({ saved: own, edited: false });
  expect(draft.now).toMatchObject({ latest: null, unconfirmed: false });
  expect(new Set(send.mock.calls.map(([save]) => save.id)).size).toBe(1);
});

it("what was typed since a second lost answer follows the cook's own save", async () => {
  const draft = await loseItAgain(own);
  draft.change(line("a", "Peppers"));
  send.mockResolvedValueOnce(own);
  expect(await draft.save()).toEqual({ saved: own, edited: true });
  act(() => void draft.now.keep());
  expect(texts(draft.now.value)).toBe("Peppers | Pepper | Pepper");
});

it.each([
  ["the save arrived first", () => Promise.resolve(own)],
  ["the save never arrived", refused(409)],
])("someone else's newer version is still a choice · %s", async (_, reply) => {
  const theirs = note("3", line("a", "Paprika"));
  const draft = await loseItAgain(theirs);
  send.mockImplementationOnce(reply);
  expect(await draft.save()).toBeNull();
  expect(draft.now).toMatchObject({ latest: theirs, unconfirmed: false });
  expect(texts(draft.now.value)).toBe("Pepper");
  await draft.failedSave();
  expect(send).toHaveBeenCalledTimes(3);
});

it("a record that shows the save answers for a third lost answer", async () => {
  const shows = vi.fn(() => false);
  const draft = await loseItAgain(own, { shows });
  shows.mockReturnValue(true);
  send.mockImplementationOnce(lost);
  expect(await draft.save()).toEqual({ saved: own, edited: false });
  expect(shows).toHaveBeenLastCalledWith(own, own.lines);
  expect(draft.now).toMatchObject({ latest: null, unconfirmed: false });
});

it("a version saved since the cook's own is found before it counts as saved", async () => {
  const theirs = note("3", line("a", "Paprika"));
  const reread = vi.fn(() => Promise.resolve<Note | null>(theirs));
  const draft = await loseItAgain(own, { reread });
  send.mockResolvedValueOnce(own);
  expect(await draft.save()).toBeNull();
  expect(draft.now).toMatchObject({ latest: theirs, unconfirmed: false });
  // What the edits can have started from, to name what they change.
  expect(draft.now.bases?.map(texts)).toEqual(["Pepper", "Salt"]);
});

it.each([
  ["lost", lost],
  ["refused", refused(404)],
])("a save stays unconfirmed while the read after it is %s", async (_, no) => {
  const reread = vi.fn<() => Promise<Note | null>>(no);
  const draft = await loseItAgain(own, { reread });
  send.mockResolvedValue(own);
  await draft.failedSave();
  expect(draft.now).toMatchObject({ latest: null, unconfirmed: true });
  reread.mockResolvedValueOnce(own);
  expect(await draft.save()).toEqual({ saved: own, edited: false });
});

it.each([
  ["and the record had not moved", true],
  ["and the record had moved", false],
])("a repeated save gives the record as it is now, %s", async (_, still) => {
  // The same revision, with something beside it that changed since the save was first answered.
  const fresh = { ...own, stock: "none" };
  const more = { reread: () => Promise.resolve<Note | null>(fresh) };
  let draft: ReturnType<typeof screen>;
  if (still) {
    draft = screen(saved, more);
    draft.change(line("a", "Pepper"));
    send.mockImplementationOnce(lost);
    await draft.failedSave();
  } else draft = await loseItAgain(own, more);
  draft.change(line("a", "Pepper and lime"));
  send.mockResolvedValueOnce(own);
  const outcome = await draft.save();
  expect(outcome?.edited).toBe(true);
  expect(outcome?.saved).toBe(fresh);
  expect(draft.now.latest).toBe(fresh);
});

it("a newer record found while a save is unconfirmed is no conflict yet", async () => {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  send.mockImplementationOnce(lost);
  await draft.failedSave();
  act(() => draft.now.review(own));
  expect(draft.now).toMatchObject({ latest: null, unconfirmed: true });
  send.mockResolvedValueOnce(own);
  expect(await draft.save()).toEqual({ saved: own, edited: false });
});

it("a save the record never received waits for the cook", async () => {
  await loseReply();
  const draft = screen(saved);
  expect(send).toHaveBeenCalledTimes(1);
  expect(draft.now).toMatchObject({ latest: null, unconfirmed: true });
});

it("a conflict keeps the edits and what they started from across a reload", () => {
  const first = screen(saved);
  first.change(line("a", "Pepper"));
  const head = note("2", line("a", "Paprika"));
  act(() => first.now.review(head));
  expect(first.now.latest).toBe(head);
  first.unmount();
  const second = screen(head);
  expect(second.now).toMatchObject({ latest: head, revision: "1" });
  let kept: Note | null = null;
  act(() => void (kept = second.now.keep()));
  expect(kept).toBe(head);
  expect(texts(second.now.value)).toBe("Pepper | Paprika | Salt");
  expect(second.now).toMatchObject({ latest: null, revision: "2" });
  expect(copies()).toEqual([expect.stringMatching(/\/2$/)]);
});

it("taking the latest record drops the edits", () => {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  const head = note("2", line("a", "Paprika"));
  act(() => draft.now.review(head));
  act(() => draft.now.start(head));
  expect(draft.now).toMatchObject({ latest: null, changed: false });
  expect(texts(draft.now.value)).toBe("Paprika");
  expect(copies()).toEqual([]);
});

it.each(["reply", "refusal"])(
  "a late %s changes neither the draft opened since nor the stored copy",
  async (kind) => {
    const draft = screen(saved);
    draft.change(line("a", "Pepper"));
    let settle!: () => void;
    send.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        settle = () =>
          kind === "reply"
            ? resolve(note("2", line("a", "Pepper")))
            : reject(new RequestError("Conflict", 409));
      }),
    );
    let saving!: Promise<unknown>;
    act(() => {
      saving = draft.now.save().catch(() => null);
    });
    const other = { ...note("1", line("z", "Other")), id: "other" };
    act(() => draft.now.close());
    act(() => void draft.now.open(other));
    settle();
    await act(async () => expect(await saving).toBeNull());
    expect(texts(draft.now.value)).toBe("Other");
    // The next open settles it.
    expect(copies()).toEqual([expect.stringContaining("note%3An/1")]);
  },
);

it("a late reply leaves the same record alone once it was closed and reopened", async () => {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  const next = note("2", line("a", "Pepper"));
  let answer!: (reply: Note) => void;
  send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  let saving!: Promise<unknown>;
  act(() => {
    saving = draft.now.save();
  });
  act(() => draft.now.close());
  act(() => void draft.now.open(saved));
  draft.change(line("a", "Peppers"));
  answer(next);
  await act(async () => expect(await saving).toBeNull());
  expect(texts(draft.now.value)).toBe("Peppers");
  // Saving again repeats the first request and finds out.
  send.mockResolvedValueOnce(next);
  expect(await draft.save()).toEqual({ saved: next, edited: true });
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
});

it("edits made while a save is on its way wait for a review", async () => {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  const next = note("2", line("a", "Pepper"));
  let answer!: (reply: Note) => void;
  send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  let saving!: Promise<unknown>;
  act(() => {
    saving = draft.now.save();
  });
  draft.change(line("a", "Peppers"));
  answer(next);
  await act(async () =>
    expect(await saving).toEqual({ saved: next, edited: true }),
  );
  expect(texts(draft.now.value)).toBe("Peppers");
  expect(draft.now.latest).toBe(next);
});

it("a reply that is not this screen's changes nothing", async () => {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  send.mockResolvedValueOnce(null);
  expect(await draft.save()).toBeNull();
  expect(draft.now).toMatchObject({ unconfirmed: true, revision: "1" });
});

it("closing while a save is being confirmed keeps this tab's copy", async () => {
  await loseReply();
  const next = note("2", line("a", "Pepper"));
  let answer!: (reply: Note) => void;
  send.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const draft = screen(next);
  act(() => draft.now.close());
  await act(async () => answer(next));
  expect(draft.now.value).toBeNull();
  expect(copies()).toHaveLength(1);
});

it("keeping the edits gives up on a save that is still unconfirmed", async () => {
  await loseReply();
  const next = note("2", line("a", "Pepper"));
  send.mockImplementationOnce(lost).mockResolvedValueOnce(note("3"));
  const draft = screen();
  await act(() => expect(draft.now.open(next)).rejects.toThrow());
  act(() => void draft.now.keep());
  expect(draft.now.unconfirmed).toBe(false);
  await draft.save();
  expect(send.mock.calls[2][0]).toMatchObject({ revision: "2" });
  expect(send.mock.calls[2][0].id).not.toBe(send.mock.calls[0][0].id);
});

it("discard drops this tab's copy and close leaves it", () => {
  const draft = screen(saved);
  draft.change(line("a", "Pepper"));
  act(() => draft.now.close());
  expect(draft.now.value).toBeNull();
  expect(copies()).toHaveLength(1);
  act(() => void draft.now.open(saved));
  act(() => draft.now.discard());
  expect(draft.now.value).toBeNull();
  expect(copies()).toEqual([]);
});
