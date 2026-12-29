import { useRef, useState, type ReactNode } from "react";
import { useOnline } from "../pages/useOnline";
import { Button } from "../parts/Button";
import { Problem, Section } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { Question } from "../Question";
import { useFocusLost } from "../useFocusLost";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
  type Refusal,
} from "../usePanelRequest";
import { useUpdates, type Updates as State } from "./useUpdates";
import { focusInView } from "../steadyPage";

type Offer = NonNullable<State["update"]>;
type Cooks = Pick<Refusal, "cooks" | "others_cook" | "cooks_digest">;

const day = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
});
const moment = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
  hour: "numeric",
  minute: "2-digit",
});
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const on = (raw: string) => day.format(new Date(raw));
const at = (raw: string) => moment.format(new Date(raw));

/** How a request ended without a new release. */
const ENDINGS: Record<NonNullable<State["problem"]>["code"], string> = {
  did_not_work:
    "The app runs the version from before. Everything you saved is still there.",
  cooking:
    "It was not installed, because somebody began to cook. Nothing has changed.",
  cut_off: "It was cut off before it was installed. Nothing has changed.",
  not_possible:
    "The PC could not install it. Nothing has changed. If that happens again, somebody has to look at the PC.",
};

/** What Settings says about updates of the app, with a button for one that waits. */
export function Updates({
  keepsText,
}: {
  /** Whether the page holds something that a reload would lose. */
  keepsText: () => boolean;
}) {
  const { state, data, error, again, look, away, installed } =
    useUpdates(keepsText);
  const heading = useRef<HTMLHeadingElement>(null);
  if (state === "missing" || (data && !data.managed)) return null;
  return (
    <>
      <Section title="Updates" headingRef={heading}>
        {state === "loading" && <Loading words="Loading the updates…" />}
        {state === "failed" && (
          <Failed
            title="The updates could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {data && (
          <div>
            {/* One place for all that happens, so that a screen reader says each change. */}
            <div role="status" className="grid gap-2 not-empty:mb-4">
              <Now data={data} away={away} installed={installed} />
            </div>
            <div className="grid justify-items-start gap-4">
              {!data.running && data.update && (
                <Install
                  offer={data.update}
                  look={look}
                  toHeading={() => heading.current}
                />
              )}
              <About data={data} />
              {error && <Problem>{error}</Problem>}
            </div>
          </div>
        )}
      </Section>
      {data?.whats_new && (
        <Section title="What’s new">
          <p className="text-quiet">Came on {on(data.whats_new.came_at)}</p>
          <ul className="grid list-disc gap-2 pl-5">
            {data.whats_new.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/** What happens now, or how the last request ended. */
function Now({
  data: { running, problem },
  away,
  installed,
}: {
  data: State;
  away: string;
  installed: boolean;
}) {
  if (away === "long")
    return (
      <Said title="The app has not come back.">
        It has given no answer for 10 minutes. Somebody has to look at the PC.
      </Said>
    );
  if (away)
    return (
      <Said title="The app is restarting…">
        That takes about a minute. This page goes on by itself.
      </Said>
    );
  if (running?.state === "installing")
    return (
      <Said title="The update is being installed…">
        The app is away for about a minute. This page goes on by itself.
      </Said>
    );
  if (running?.by === "request")
    return (
      <Said title="The update is being checked…">
        That takes about 10 minutes, and the app works as usual meanwhile. Then
        it is away for about a minute. Started at{" "}
        {clock.format(new Date(running.started_at))}.
      </Said>
    );
  if (running)
    return <Said title="The app is looking for updates right now." />;
  if (problem)
    return (
      <Said
        title={`The update on ${at(problem.at)}${problem.code === "did_not_work" ? " didn’t work" : ""}`}
      >
        {ENDINGS[problem.code]}
      </Said>
    );
  if (installed) return <Said title="The update is installed." />;
  return null;
}

const Said = ({ title, children }: { title: string; children?: ReactNode }) => (
  <>
    <p className="font-bold">{title}</p>
    {children && <p>{children}</p>}
  </>
);

/** When the app was updated, and whether it looks for more. It cannot know that nothing newer exists. */
const About = ({ data: { updated_at, looks, looked_at } }: { data: State }) => (
  <div className="grid gap-1">
    {updated_at && <p>Last updated on {at(updated_at)}.</p>}
    <p>
      {!looks
        ? "The app does not look for updates by itself. Whoever looks after the PC can turn that on."
        : looked_at
          ? `Looked for updates on ${on(looked_at)}.`
          : "The app looks for updates at night. It has not done so yet."}
    </p>
  </div>
);

/** What a yes to this question installs, and whom it interrupts. */
type Asking = {
  offer: Offer;
  /** Who cooks. Null before anyone knows. */
  cooks: Cooks | null;
  /** Another update waited than the one that was asked about before. */
  another?: boolean;
};

const Line = ({ children }: { children: ReactNode }) => (
  <span className="mt-2 block first:mt-0">{children}</span>
);

function wordsOf({ offer, cooks, another }: Asking) {
  if (cooks)
    return (
      <>
        {cooks.cooks?.map(({ started_by, dish_titles }, i) => (
          <Line key={i}>
            {started_by} is cooking{" "}
            {dish_titles.length ? dish_titles.join(" and ") : "something"}.
          </Line>
        ))}
        {cooks.others_cook && (
          <Line>Somebody else who uses this app is cooking.</Line>
        )}
        <Line>
          Once the checks are done, the app is away for about a minute. Timers
          go on meanwhile.
        </Line>
      </>
    );
  return (
    <>
      {another && <Line>Another update is ready by now.</Line>}
      <Line>
        Checks come first and take about 10 minutes. The app works as usual
        meanwhile. Then it is away for about a minute.
      </Line>
      <Line>
        {offer.changes_database
          ? "Going back to the version before is possible later, but it would lose everything saved after the update."
          : "Going back to the version before is possible later and would lose nothing."}
      </Line>
    </>
  );
}

/** An update that waits, with the button and its questions. */
function Install({
  offer,
  look,
  toHeading,
}: {
  offer: Offer;
  /** Reads again what waits. */
  look: () => Promise<State | null>;
  toHeading: () => HTMLElement | null;
}) {
  const online = useOnline();
  const { write, run, busy, error } = usePanelRequest();
  const [asked, setAsked] = useState<Asking | null>(null);
  // The button goes once an update runs.
  const box = useFocusLost<HTMLDivElement>(() => focusInView(toHeading()));

  const ask = ({ offer, cooks }: Asking) =>
    void run(async () => {
      try {
        const reply = await write("/updates", "POST", {
          offer: offer.offer,
          cooks_digest: cooks?.cooks_digest ?? null,
        });
        if (reply) await look();
      } catch (e) {
        const why = whyRefused(e);
        if (why?.code === "somebody_cooks")
          return setAsked({ offer, cooks: why });
        if (!why)
          throw new Error(`It is not known whether it starts. ${errorText(e)}`);
        if (!isFinal(e)) throw e;
        // The page shows what is true now. What waits instead is another question.
        const next = (await look())?.update;
        if (why.stale && next?.can_install)
          setAsked({ offer: next, cooks: null, another: true });
      }
    });
  return (
    <div ref={box} className="grid justify-items-start gap-3">
      <p className="font-bold">An update is ready.</p>
      {!offer.can_install ? (
        <p>
          It cannot be installed from here yet. Whoever looks after the PC has
          to set up the PC for it first.
        </p>
      ) : (
        <>
          <p>
            {offer.changes_database
              ? "It needs your OK, because it changes how the app stores your data."
              : "It needs your OK, because the app installs nothing by itself."}
          </p>
          {online ? (
            <Button
              look="main"
              busy={busy && "Starting…"}
              onClick={() => setAsked({ offer, cooks: null })}
            >
              Install the update
            </Button>
          ) : (
            <p>There is no connection, so it cannot be installed right now.</p>
          )}
          {error && !busy && (
            <Problem>{error} Press “Install the update” again.</Problem>
          )}
        </>
      )}
      <Question
        asked={
          asked && {
            title: asked.cooks
              ? "Somebody is cooking. Install anyway?"
              : "Install the update?",
            words: wordsOf(asked),
            yes: asked.cooks ? "Install anyway" : "Install",
            no: "Not now",
            safe: !asked.cooks,
            act: () => ask(asked),
          }
        }
        onClose={() => setAsked(null)}
      />
    </div>
  );
}
