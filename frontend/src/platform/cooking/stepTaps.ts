import type { Reply } from "../api";
import type { Checked } from "../cookSessionApi";
import { pressOver } from "../steadyPage";
import { isFinal, whyRefused } from "../usePanelRequest";
import type { Cook } from "./cooks";
import { urlOf, type Press, type Step } from "./presses";

/** So long the next tap waits for an answer, and the page before it says that none came. */
export const WAIT_MS = 10_000;

/** How the words of a press begin that found its cook gone. */
export const HAS_ENDED = "This cook has ended";
export const NOT_SAVED =
  "No answer yet, so this step may not be saved. Tap it again, or go on.";
const MOVED = "The place changed on another device";

/**
 * - `waits` · for the answer to an earlier request
 * - `sent` · on its way
 * - `arrived` · saved, and the cook is read again
 * - `asks` · it ended without an answer, or what came of it could not be read
 */
type Phase = "waits" | "sent" | "arrived" | "asks";
/** The step of one part that was tapped last, itself or by a time in it. */
export type Tap = {
  recipe: string;
  cookId: string;
  step: Step;
  kind: "move" | "timer";
  /** Its press in `presses`. */
  name: string;
  phase: Phase;
  /** The page shows this step and not the one that the server had last. */
  ahead: boolean;
  /** No answer came for `WAIT_MS`. */
  late: boolean;
};
type OwnTap = Tap & {
  /** The steps before it. Null while the recipe that is cooked is not known. */
  before: string[] | null;
  /** The `operation_id` of its newest request, and the version that this names once it was sent. */
  id: string;
  version: number | null;
  /** The newest version of the cook that it may change, because nobody else has moved since. */
  seen: number;
  /** The steps of its part that were done then, and those of them that only a timer had ended. */
  from: { done: ReadonlySet<string>; ended: ReadonlySet<string> };
  at: number;
  /** The same request was sent before. */
  again: boolean;
  /** It was made in the card, or its page was left, so words about it stand at the top. */
  away: boolean;
};
/** A request that changes a place. It stays while a tap waits, to tell an own change from another. */
type Asked = {
  id: string;
  cookId: string;
  scope: string;
  /** The version that it changes, or null when the server does not compare it. */
  version: number | null;
  sentAt: number;
  /** The server can still get it, or its answer can still come. */
  open: boolean;
  /** The next tap waits for its answer. */
  blocks: boolean;
  /** Whether the steps that are done are what it asked for. */
  made: (done: ReadonlySet<string>) => boolean;
};
/** How far a cook is, as a refusal and the read of one cook say it. */
type Progress = {
  version?: number;
  checks_version?: number;
  checks?: Checked[];
};

type Needs = {
  write: (path: string, body: object) => Promise<Reply<"SavedCook"> | null>;
  /** Reads the cooks again and hands them to `read`. Null without an answer. */
  look: () => Promise<Cook[] | null>;
  cooks: () => Cook[];
  presses: () => Press[];
  change: (next: (all: Press[]) => Press[]) => void;
  /** Puts words beside a step, or at the top of the page without one. */
  say: (recipe: string, words: string, stepId?: string) => void;
  /** Whether this device dropped the cook. */
  dropped: (cookId: string) => boolean;
  /** Draws the taps. */
  show: (taps: Tap[]) => void;
};

const isYoung = (since: number) => {
  // A clock that was set back must not make anybody wait.
  const age = Date.now() - since;
  return age >= 0 && age < WAIT_MS;
};
const exactly = (steps: string[] | null) => (done: ReadonlySet<string>) =>
  !!steps && done.size === steps.length && steps.every((id) => done.has(id));
const stepOf = ({ body }: Press) => body.step as Step;
export const sentence = (words: string) =>
  /[.!?]$/.test(words) ? words : words + ".";

/**
 * The steps that were tapped and are not saved yet. The page shows each at once.
 *
 * - The last tap of a part wins. One request about a place goes after the other, so that this device
 *   never overtakes itself, but none waits longer than `WAIT_MS`. No request is cut off.
 * - A tap changes the place that the page showed. If someone else has moved that part since, it is
 *   dropped. What they do with another part, a timer or an ingredient drops nothing.
 * - The server refuses a request for an older version. Its refusal tells whether the change in
 *   between was an own request without an answer. That one is never repeated to find out.
 */
export function stepTaps(needs: Needs) {
  let taps: OwnTap[] = [];
  let asked: Asked[] = [];
  const waits = new Set<ReturnType<typeof setTimeout>>();

  const later = (ms: number, act: () => void) => {
    const wait = setTimeout(() => {
      waits.delete(wait);
      act();
    }, ms);
    waits.add(wait);
  };
  let shown = 0;
  const draw = () => {
    // Every read of the cooks ends here, mostly without a tap.
    if (!shown && !taps.length) return;
    shown = taps.length;
    needs.show(taps.map((tap) => ({ ...tap })));
  };
  const tapOn = (cookId: string, scope: string) =>
    taps.find((tap) => tap.cookId === cookId && tap.step.scope_id === scope);
  const isOn = (tap: OwnTap) => taps.includes(tap);
  const bodyOf = ({ step, version, seen, id }: OwnTap) => ({
    ...{ step, version: version ?? seen, operation_id: id },
  });
  const pathOf = ({ cookId }: Tap) => urlOf(cookId) + "/move";

  /** Keeps the press for a reload. Of two in one part only the later one is still wanted. */
  const keep = (tap: OwnTap) => {
    const { name, recipe } = tap;
    const path = pathOf(tap);
    needs.change((all) => [
      ...all.filter(
        (press) =>
          press.kind !== "move" ||
          press.path !== path ||
          stepOf(press).scope_id !== tap.step.scope_id,
      ),
      {
        ...{ name, recipe, kind: "move", path, body: bodyOf(tap) },
        ...{ before: [], pressedAt: tap.at },
      },
    ]);
  };
  const forgetPress = ({ kind, name }: Tap) => {
    if (kind === "move")
      needs.change((all) => all.filter((press) => press.name !== name));
  };
  /** Takes a tap off. Its request can still be on its way. */
  const forget = (tap: OwnTap, withPress = true) => {
    taps = taps.filter((each) => each !== tap);
    if (withPress) forgetPress(tap);
  };
  const tell = ({ recipe, step, away }: OwnTap, words: string) =>
    needs.say(recipe, words, away ? undefined : step.step_id);
  const refuse = (tap: OwnTap, words: string) => {
    forget(tap);
    tell(tap, words);
    draw();
    void needs.look();
  };

  const watch = (tap: OwnTap) => {
    const { at } = tap;
    later(WAIT_MS, async () => {
      // The words take room, and must not move what is pressed.
      await pressOver();
      const waiting = tap.phase === "waits" || tap.phase === "sent";
      if (!isOn(tap) || tap.at !== at || !waiting || !tap.ahead) return;
      tap.late = true;
      draw();
    });
  };

  const close = (id: string) => {
    for (const each of asked) if (each.id === id) each.open = false;
  };
  const doneIn = (scope: string, { checks = [] }: Progress) =>
    new Set(
      checks
        .filter((each) => each.scope_id === scope && each.kind === "step")
        .map((each) => each.line_id),
    );
  /** Who changed the place since the tap. `there` is the step that was tapped. */
  function judge(tap: OwnTap, progress: Progress) {
    const { checks_version = 0 } = progress;
    if (checks_version <= tap.seen) return "nobody";
    const done = doneIn(tap.step.scope_id, progress);
    if (exactly(tap.before)(done)) return "there";
    const { from } = tap;
    if (
      [...done].every((id) => from.done.has(id)) &&
      [...from.done].every((id) => done.has(id) || from.ended.has(id))
    )
      return "nobody";
    const own = asked.some(
      (each) =>
        each.cookId === tap.cookId &&
        // What this device did to another part explains nothing here.
        each.scope === tap.step.scope_id &&
        each.id !== tap.id &&
        // The checks of another part can have changed after it.
        (each.version ?? 0) < checks_version &&
        each.made(done),
    );
    return own ? "own" : "other";
  }

  /** Nobody else has moved the part of a tap, so it may change what the server has now. */
  const follow = (tap: OwnTap, progress: Progress) => {
    tap.seen = Math.max(tap.seen, progress.version ?? 0);
    const done = doneIn(tap.step.scope_id, progress);
    // A step that a timer ended is not checked, and still counts as done.
    for (const id of tap.from.ended) if (tap.from.done.has(id)) done.add(id);
    tap.from = { ...tap.from, done };
  };

  /** Sends what waits in a cook, unless a request about its place is still young. */
  function flush(cookId: string) {
    for (const tap of taps) {
      if (tap.cookId !== cookId || tap.phase !== "waits") continue;
      const busy = asked.filter(
        (each) =>
          each.cookId === cookId &&
          each.open &&
          each.blocks &&
          isYoung(each.sentAt),
      );
      if (!busy.length || !isYoung(tap.at)) {
        void send(tap);
        continue;
      }
      const until = Math.max(...busy.map(({ sentAt }) => sentAt));
      later(Math.min(until, tap.at) + WAIT_MS - Date.now(), () =>
        flush(cookId),
      );
    }
  }

  /**
   * The server is past a request for an older version: it was saved, or it never will be. Only for
   * a read that says who changed the place, or a tap that waits would go out for one that is gone.
   */
  function pass(cookId: string, version: number) {
    for (const each of asked)
      if (each.cookId === cookId && (each.version ?? version) < version)
        each.open = false;
    flush(cookId);
  }

  async function send(tap: OwnTap) {
    const { cookId, step, id, before } = tap;
    tap.phase = "sent";
    tap.version ??= tap.seen;
    const { version } = tap;
    keep(tap);
    const request: Asked = {
      ...{ id, cookId, version, scope: step.scope_id, sentAt: Date.now() },
      ...{ open: true, blocks: true, made: exactly(before) },
    };
    asked = [...asked, request];
    draw();
    let reply;
    try {
      reply = await needs.write(pathOf(tap), bodyOf(tap));
    } catch (e) {
      return isFinal(e) ? wasRefused(tap, request, e) : wasLost(tap, request);
    }
    if (!reply) return;
    close(id);
    if (isOn(tap) && tap.id === id) tap.phase = "arrived";
    heard(cookId, reply);
    if (!isOn(tap)) return flush(cookId);
    needs.change((all) =>
      all.map((press) =>
        press.name === tap.name ? { ...press, arrived: true } : press,
      ),
    );
    await readAfter(tap);
  }

  /** The cook as it is after a tap was saved. */
  async function readAfter(tap: OwnTap) {
    const { cookId, step } = tap;
    tap.phase = "arrived";
    tap.late = false;
    draw();
    flush(cookId);
    const found = await needs.look();
    if (isOn(tap)) {
      tap.phase = "asks";
      return draw();
    }
    // Someone has tapped again since.
    if (!found || !tap.again || tapOn(cookId, step.scope_id)) return;
    const cook = found.find((each) => each.id === cookId);
    const part = cook?.parts.find((each) => each.scope_id === step.scope_id);
    if (!cook) tell(tap, HAS_ENDED + ".");
    else if (part?.current_step?.step_id !== step.step_id)
      tell(
        tap,
        "Your earlier press had arrived, and the place has changed since.",
      );
  }

  function wasLost(tap: OwnTap, request: Asked) {
    request.open = false;
    const copy = asked.some((each) => each.open && each.id === tap.id);
    if (isOn(tap) && tap.phase === "sent" && tap.id === request.id && !copy) {
      tap.phase = "asks";
      tap.late = false;
      draw();
      void needs.look();
    }
    flush(tap.cookId);
  }

  function wasRefused(tap: OwnTap, request: Asked, e: unknown) {
    const { cookId } = tap;
    asked = asked.filter((each) => each.id !== request.id);
    const last = tapOn(cookId, tap.step.scope_id);
    const isLast = last === tap && tap.phase === "sent";
    // A later one has its own answer, and an older request is out of date by now.
    if (!last || (isLast ? tap.id !== request.id : last.phase !== "waits"))
      return flush(cookId);
    const why = whyRefused(e);
    if (why?.code !== "cook_session_changed")
      refuse(
        last,
        why?.code === "already_closed"
          ? HAS_ENDED + "."
          : sentence(why?.message ?? ""),
      );
    else {
      const by = judge(last, why);
      const { version = 0 } = why;
      if (by === "other" || version <= request.version!) refuse(last, MOVED);
      else {
        follow(last, why);
        if (isLast && by === "there") return void readAfter(tap);
        if (isLast) {
          // Refused, so the next one is a new request.
          tap.id = crypto.randomUUID();
          tap.version = null;
          tap.phase = "waits";
          keep(tap);
        }
      }
    }
    flush(cookId);
  }

  /** What `Asked` needs of a request that `useCooking` sends itself. */
  const others = (
    cookId: string,
    scope: string,
    made: Asked["made"],
    blocks: boolean,
  ) => {
    const request: Asked = {
      ...{ id: crypto.randomUUID(), cookId, scope, version: null },
      ...{ sentAt: Date.now(), open: true, blocks, made },
    };
    asked = [...asked, request];
    return request;
  };
  const baseOf = (
    cookId: string,
    scope: string,
    last?: OwnTap,
  ): Pick<OwnTap, "seen" | "from"> => {
    // The page did not show what the server had since.
    if (last?.ahead) return { seen: last.seen, from: last.from };
    const cook = needs.cooks().find(({ id }) => id === cookId);
    const part = cook?.parts.find((each) => each.scope_id === scope);
    const ended = (cook?.timers ?? []).flatMap(({ status, step }) =>
      status === "overdue" && step?.scope_id === scope ? [step.step_id] : [],
    );
    return {
      seen: cook?.version ?? 1,
      from: { done: new Set(part?.done_step_ids), ended: new Set(ended) },
    };
  };

  /** How far one cook is: read on its page, or the reply to an own write. Others can have moved it. */
  function heard(cookId: string, progress: Progress) {
    const { version = 0 } = progress;
    for (const tap of taps) {
      const waiting = tap.phase === "waits" || tap.phase === "sent";
      if (tap.cookId !== cookId || !waiting || !tap.ahead) continue;
      if (version <= tap.seen) continue;
      const by = judge(tap, progress);
      // Without the steps before it nobody can tell whether it was saved. Its answer will say.
      if (by === "other" && !tap.before && tap.phase === "sent") continue;
      if (by !== "other") follow(tap, progress);
      // The server does not compare the version of a timer, so that one still counts.
      else if (tap.kind === "timer") tap.ahead = false;
      else {
        forget(tap);
        tell(tap, MOVED);
      }
    }
    pass(cookId, version);
    draw();
  }

  return {
    /** Makes a step the current one. `before` are the steps before it in the recipe that is cooked. */
    go(
      recipe: string,
      cookId: string,
      step: Step,
      before: string[] | null = null,
    ) {
      const last = tapOn(cookId, step.scope_id);
      if (last?.ahead && last.step.step_id === step.step_id) {
        const again = last.late || last.phase === "asks";
        if (!again) return;
        if (last.kind === "move") {
          last.at = Date.now();
          last.late = false;
          last.again = true;
          needs.say(recipe, "");
          watch(last);
          return void send(last);
        }
      }
      // Its words said to go on, so nothing waits any longer for what is on its way.
      if (last?.late)
        for (const each of asked)
          if (each.cookId === cookId) each.blocks = false;
      const name = JSON.stringify(["move", cookId, step]);
      const base = baseOf(cookId, step.scope_id, last);
      if (last) forget(last);
      // One without an answer, whose place the page has not kept.
      const lost = needs.presses().find((press) => press.name === name);
      const tap: OwnTap = {
        ...{ recipe, cookId, step, before, name, kind: "move", ...base },
        ...{ phase: "waits", ahead: true, late: false, away: false },
        id: lost?.body.operation_id ?? crypto.randomUUID(),
        version: lost ? Number(lost.body.version) : null,
        ...{ at: Date.now(), again: !!lost },
      };
      taps = [...taps, tap];
      keep(tap);
      needs.say(recipe, "");
      watch(tap);
      draw();
      flush(cookId);
    },

    /** A time was pressed, in the list or in the card. That makes its step the current one too. */
    time(
      recipe: string,
      cookId: string,
      step: Step,
      before: string[] | null,
      name: string,
      inList: boolean,
    ) {
      const { scope_id, step_id } = step;
      const last = tapOn(cookId, scope_id);
      const request = others(
        cookId,
        scope_id,
        // Later steps keep their checks.
        (done) =>
          !!before?.every((each) => done.has(each)) && !done.has(step_id),
        true,
      );
      const same =
        last?.ahead && last.kind === "move" && last.step.step_id === step_id;
      let tap: OwnTap | null = null;
      if (!same) {
        const base = baseOf(cookId, scope_id, last);
        if (last) forget(last);
        tap = {
          ...{ recipe, cookId, step, before, name, kind: "timer", ...base },
          ...{ phase: "sent", ahead: true, late: false, away: !inList },
          ...{ id: request.id, version: null, at: request.sentAt },
          again: false,
        };
        taps = [...taps, tap];
        watch(tap);
        draw();
      }
      const now = (phase: Phase) => {
        if (tap && isOn(tap)) Object.assign(tap, { phase, late: false });
        draw();
        flush(cookId);
      };
      return {
        /** The cook is read next. */
        saved(progress: Progress) {
          close(request.id);
          if (tap && isOn(tap)) tap.phase = "arrived";
          heard(cookId, progress);
          now("arrived");
        },
        /** That read got no answer. */
        unread: () => now("asks"),
        refused() {
          asked = asked.filter((each) => each !== request);
          const last = tapOn(cookId, scope_id);
          if (last && (last === tap || last.phase === "waits")) forget(last);
          draw();
          flush(cookId);
        },
        lost() {
          request.open = false;
          now("asks");
        },
      };
    },

    /** A timer is stopped, which marks its step as done. Call the result with what came of it. */
    stop(cookId: string, { scope_id, step_id }: Step) {
      const last = tapOn(cookId, scope_id);
      const { from } = baseOf(cookId, scope_id, last);
      const request = others(
        cookId,
        scope_id,
        (done) =>
          done.has(step_id) &&
          [...done].every((id) => id === step_id || from.done.has(id)) &&
          [...from.done].every((id) => done.has(id) || from.ended.has(id)),
        false,
      );
      return () => {
        request.open = false;
      };
    },

    /** What the household cooks now, asked after everything that got an answer. */
    read(cooks: Cook[]) {
      for (const tap of taps) {
        const { cookId, step, phase, seen } = tap;
        const cook = cooks.find(({ id }) => id === cookId);
        const part = cook?.parts.find(
          (each) => each.scope_id === step.scope_id,
        );
        if (phase === "arrived" || phase === "asks") forget(tap, false);
        else if (!cook) {
          forget(tap);
          if (!needs.dropped(cookId)) tell(tap, HAS_ENDED + ".");
        } else if (!part || part.recorded) forget(tap);
        else if (
          phase === "sent" &&
          cook.version > seen &&
          part.current_step?.step_id === step.step_id
        )
          // From here on the page shows what the server has.
          Object.assign(tap, { ahead: false, late: false });
      }
      // The page shows by now what came of the others.
      asked = asked.filter(
        ({ cookId, open }) =>
          cooks.some(({ id }) => id === cookId) &&
          (open || taps.some((tap) => tap.cookId === cookId)),
      );
      draw();
    },

    heard,

    /** Whether the press of this name is about to be answered, so that no read settles it. */
    isSending: (name: string) =>
      taps.some(
        (tap) =>
          tap.name === name && (tap.phase === "waits" || tap.phase === "sent"),
      ),

    /** The page of a recipe was left. What is on its way goes on. */
    left(recipe: string) {
      for (const tap of taps) {
        if (tap.recipe !== recipe) continue;
        tap.away = true;
        if (tap.phase === "asks") forget(tap, false);
      }
      draw();
    },

    /** Forgets everything, because the person has gone. */
    close() {
      for (const wait of waits) clearTimeout(wait);
      waits.clear();
      taps = [];
      asked = [];
    },
  };
}
export type StepTaps = ReturnType<typeof stepTaps>;
