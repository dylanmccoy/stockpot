/** A server that moves the cook of a curry as the real one does, over a line that a test can cut. */
import { act } from "@testing-library/react";
import type { Document } from "../api";
import { refuse } from "../fakeServer";
import {
  curryDocument,
  listedCook,
  partAt,
  readCook,
  timerOf,
} from "./cooking.fixture";
import type { Cook, CookPart, CookTimer } from "./cooks";
import { household } from "./household.fixture";

type Body = {
  operation_id: string;
  version: number;
  step: { scope_id: string; step_id: string };
  label?: string;
  duration_seconds?: number;
};
/** One request on its way. */
export type Sent = {
  body: Body;
  /** The step that it is for, counted from 1. */
  step: number;
  /** The server gets it. Its answer waits for `answer`. */
  arrive: () => void;
  /** The server gets it if it has not yet, and the page hears what came of it. */
  answer: () => Promise<void>;
  /** The connection breaks. */
  lose: () => Promise<void>;
};
type Pot = {
  scope_id: string;
  step: number;
  /** Later steps that are done too, because a time goes back without undoing them. */
  later?: number[];
  over?: Partial<CookPart>;
};

const numberOf = (step_id: string) => Number(step_id.replace("step", ""));

/** A cook at step 3 of 8, whose last check changed before its last timer did. */
export function stove({
  pots = [{ scope_id: "curry", step: 3 }] as Pot[],
  documents = {} as Record<string, Document>,
  ...over
}: {
  pots?: Pot[];
  /** What was pinned of a pot, if that is not the curry. */
  documents?: Record<string, Document>;
} & Parameters<typeof household>[0] = {}) {
  const at = {
    ...{
      version: 10,
      checks_version: 8,
      pots: pots.map((pot) => ({ ...pot })),
    },
    ...{ timers: [] as CookTimer[], ended: false },
  };
  /** Whether requests about steps wait for the test. The first one is `sent[0]`. */
  const line = { holds: false, sent: [] as Sent[] };
  const documentOf = (scope: string) => documents[scope] ?? curryDocument();
  const stepsOf = (scope: string) => documentOf(scope).steps;
  const place = (pot: Pot) =>
    stepsOf(pot.scope_id).findIndex(({ id }) => id === "step" + pot.step) + 1;
  const doneOf = (pot: Pot) => {
    const later = (pot.later ?? []).map((step) => "step" + step);
    return stepsOf(pot.scope_id)
      .filter(({ id }, index) => index < place(pot) - 1 || later.includes(id!))
      .map(({ id }) => id!);
  };
  const cook = (): Cook =>
    listedCook({
      ...{ version: at.version, timers: at.timers },
      parts: at.pots.map((pot) =>
        partAt(documentOf(pot.scope_id), place(pot), {
          ...{ scope_id: pot.scope_id, dish_id: pot.scope_id },
          done_step_ids: doneOf(pot),
          ...pot.over,
        }),
      ),
    });
  const progress = () => ({
    ...{ version: at.version, checks_version: at.checks_version },
    checks: at.pots.flatMap((pot) =>
      doneOf(pot).map((id) => ({
        ...{ scope_id: pot.scope_id, kind: "step", line_id: id },
      })),
    ),
  });
  const whole = () => ({ ...readCook(cook(), documents), ...progress() });
  const show = () => (made.world.cooks = at.ended ? [] : [cook()]);
  /** What someone does, here or elsewhere. */
  const go = (step: number, scope = at.pots[0].scope_id, byTime = false) => {
    const pot = at.pots.find(({ scope_id }) => scope_id === scope)!;
    const before = doneOf(pot);
    pot.later = byTime
      ? before.map(numberOf).filter((done) => done > step)
      : [];
    pot.step = step;
    at.version++;
    if (before.join() !== doneOf(pot).join()) at.checks_version = at.version;
    show();
  };
  const replies = new Map<string, unknown>();
  const got = (path: string, body: Body): unknown => {
    if (replies.has(body.operation_id)) return replies.get(body.operation_id);
    if (at.ended)
      return refuse(409, { code: "already_closed", message: "It has ended." });
    const timer = path.endsWith("/timers");
    if (!timer && body.version !== at.version)
      return refuse(409, {
        ...{ code: "cook_session_changed", message: "It changed.", timers: [] },
        ...progress(),
      });
    if (timer)
      at.timers = [
        ...at.timers,
        timerOf({
          ...{ id: "t" + (at.timers.length + 1), label: body.label },
          step: body.step,
        }),
      ];
    if (body.step) go(numberOf(body.step.step_id), body.step.scope_id, timer);
    const reply = {
      ...whole(),
      ...(timer && { timer_id: at.timers[at.timers.length - 1].id }),
    };
    replies.set(body.operation_id, reply);
    return reply;
  };
  const route = (path: string) => (body: Body) => {
    let reply: { is: unknown } | null = null;
    const arrive = () => void (reply ??= { is: got(path, body) });
    return new Promise((resolve, reject) => {
      const answer = () => {
        arrive();
        resolve(reply!.is);
      };
      line.sent.push({
        ...{ body, step: numberOf(body.step?.step_id ?? ""), arrive },
        answer: () => act(async () => answer()),
        lose: () => act(async () => reject(new TypeError("Failed to fetch"))),
      });
      if (!line.holds) answer();
    });
  };
  const made: ReturnType<typeof household> = household({
    ...over,
    pinned: (listed) =>
      ({ ...readCook(listed, documents), ...progress() }) as never,
    routes: {
      "POST /cook-sessions/c1/move": route("/move"),
      "POST /cook-sessions/c1/timers": route("/timers"),
      ...over.routes,
    },
  });
  show();
  return {
    ...made,
    at,
    line,
    /** Someone else goes there. */
    go,
    /** What the server says of the cook to whoever reads or changes it. */
    whole,
    /** Something else about the cook changes, such as a timer. */
    touch: () => {
      at.version++;
      show();
    },
    show,
    end: (state = "completed") => {
      at.ended = true;
      made.world.state.c1 = state;
      show();
    },
    /** Which steps were asked for, in this order. */
    asked: () => line.sent.map(({ step }) => step),
  };
}
