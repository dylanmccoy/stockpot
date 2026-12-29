import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Link, useLocation } from "react-router-dom";
import { CookingPart, type LineCheck, type View } from "./CookingPart";
import {
  checkInWords,
  keyOf,
  partsOf,
  startedAt,
  type Part,
  type StoredCookSession,
} from "./cookSessionApi";
import { finishOf, partName } from "./cooking/cooks";
import { CookSchedule } from "./cooking/CookSchedule";
import { DropCook } from "./cooking/DropCook";
import { UnsavedChecks } from "./cooking/UnsavedChecks";
import { useCooking } from "./cooking/useCooking";
import { useKeepAwake } from "./cooking/useKeepAwake";
import { CookTimers } from "./CookTimers";
import { RecordOf } from "./finish/RecordView";
import { useOnline } from "./pages/useOnline";
import { Band } from "./parts/Band";
import { Button, buttonLook } from "./parts/Button";
import { Card } from "./parts/Card";
import { Chip, Chips } from "./parts/Chip";
import { Failed, Loading } from "./parts/States";
import { Problem } from "./parts/Section";
import { focusInPlace, focusInView, useSteadyPage } from "./steadyPage";
import { recordedIn, useCookSession } from "./useCookSession";
import { useFocusLost } from "./useFocusLost";
import { errorText } from "./usePanelRequest";

type Cooked = ReturnType<typeof useCookSession>;

const controlId = (key: string) => "cook-check-" + encodeURIComponent(key);

const WAKE_TEXT = {
  off: "",
  asking: "Asking to keep the screen awake…",
  held: "The screen is staying awake.",
  denied:
    "The screen could not be kept awake. It may sleep while you cook. Timers go on.",
  lost: "The device let the screen sleep again. Timers go on. Press the button to ask once more.",
};

/** Keeps this page and the bar below it alike, whichever of the two hears of a change first. */
function useFollowed(id: string, cook: Cooked) {
  const { cooks, look } = useCooking();
  const listed = cooks?.find((each) => each.id === id)?.version;
  const known = !!cooks;
  const { version, state } = cook.session ?? {};
  const loaded = version !== undefined;
  const latest = useRef(cook);
  latest.current = cook;
  // Also what changed while the page was loading.
  useEffect(() => {
    const { session } = latest.current;
    if (!known || !loaded || session?.state !== "active") return;
    if (listed === undefined || listed > session.version)
      void latest.current.look();
  }, [known, listed, loaded]);
  const said = useRef<string>(undefined);
  useEffect(() => {
    if (version === undefined) return;
    const now = `${version} ${state}`;
    if (said.current !== undefined && said.current !== now) void look();
    said.current = now;
  }, [version, state, look]);
}

/**
 * Goes to a heading that the address names, once it is there. It leaves someone alone who has
 * pressed or scrolled meanwhile, and nothing later moves the page.
 */
function useOpenedAt(
  hash: string,
  heading: RefObject<HTMLHeadingElement | null>,
  loaded: boolean,
) {
  const wanted = useRef(useLocation().hash === hash);
  useEffect(() => {
    const leave = () => {
      wanted.current = false;
    };
    const events = ["pointerdown", "keydown", "wheel"];
    for (const type of events) window.addEventListener(type, leave, true);
    return () => {
      for (const type of events) window.removeEventListener(type, leave, true);
    };
  }, []);
  useEffect(() => {
    if (!loaded || !wanted.current) return;
    wanted.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "start" });
  }, [loaded, heading]);
}

/** Every timer, and what keeps this device awake to ring for them. */
function Timers({
  cook,
  session: { id, timers },
  parts,
  wake,
}: {
  cook: Cooked;
  session: StoredCookSession;
  parts: Part[];
  wake: ReturnType<typeof useKeepAwake>;
}) {
  const { now, silence } = useCooking();
  const counting = timers.some(
    (timer) =>
      timer.deadline_at !== null && Date.parse(timer.deadline_at) > now(),
  );
  // While it still asks nobody knows.
  const awake = ["held", "asking"].includes(wake.status);
  return (
    <CookTimers
      timers={timers}
      offset={cook.offset}
      parts={parts}
      change={(timer, action) => {
        // This device is silent at once, as after “Stop” in the bar.
        if (action === "acknowledge") silence(timer.id);
        return cook.changeTimer(timer, action);
      }}
      start={cook.startTimer}
      cook={id}
      said={cook.message}
    >
      <div
        role="group"
        aria-label="While cooking"
        className="grid justify-items-start gap-1"
      >
        <Chip
          chosen={wake.requested}
          disabled={!wake.supported}
          onClick={wake.toggle}
        >
          Keep screen awake
        </Chip>
        {!wake.supported && (
          <p className="text-sm">
            This browser cannot keep the screen awake. Timers go on without it.
          </p>
        )}
        <p role="status" className="text-sm empty:hidden">
          {WAKE_TEXT[wake.status]}
        </p>
        {counting && !awake && (
          <p className="text-sm">This device makes no sound while it sleeps</p>
        )}
      </div>
    </CookTimers>
  );
}

/** How a cook ended, before anything else on its page. */
function Ended({
  cook,
  session,
}: {
  cook: Cooked;
  session: StoredCookSession;
}) {
  const { undone, state, cook_record_id, cook_records: records } = session;
  return (
    <Card
      tone="notice"
      className="grid justify-items-start gap-2 px-4 py-3 text-lg"
    >
      {undone ? (
        <>
          <p>
            <strong className="font-bold">
              {undone.undone_by} took this cook back.
            </strong>{" "}
            Its stock was put back.
          </p>
          {undone.cook_session_id && (
            <Link
              to={finishOf({ id: undone.cook_session_id })}
              className={buttonLook()}
            >
              Go on with it
            </Link>
          )}
        </>
      ) : state === "completed" ? (
        <>
          <p>
            <strong className="font-bold">Recorded.</strong> It cannot be
            resumed, and its checks can no longer change.
          </p>
          {!cook_record_id && (
            <Button
              busy={cook.busy && "Loading…"}
              onClick={() => void cook.refresh()}
            >
              Load the cook record
            </Button>
          )}
        </>
      ) : (
        <p>
          <strong className="font-bold">Dropped.</strong> It cannot be resumed,
          and its checks can no longer change.
          {!!records.length &&
            " What was recorded stays recorded, with its stock changes. The rest was not recorded."}
        </p>
      )}
      <p role="status" className="empty:hidden">
        {cook.message}
      </p>
    </Card>
  );
}

/** The last read failed. It goes by itself once one arrives. */
function Behind({ cook, onGone }: { cook: Cooked; onGone: () => void }) {
  const box = useFocusLost<HTMLDivElement>(onGone);
  return (
    // It comes and goes by itself, so it is not what keeps its place on the page.
    <div ref={box} data-stays>
      <Card
        tone="notice"
        role="alert"
        className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
      >
        <p className="grow basis-60">
          The progress shown may be out of date. {cook.behind}
        </p>
        <Button onClick={() => void cook.look()}>Try again</Button>
      </Card>
    </div>
  );
}

/** One dish at a time with its lines, and which one that is if there are several. */
function Dishes({
  cook,
  session,
  parts,
}: {
  cook: Cooked;
  session: StoredCookSession;
  parts: Part[];
}) {
  const { saved, changes, pending, conflict, held } = cook.checks;
  const recorded = recordedIn(session);
  const active = session.state === "active";
  // It never changes by itself, also when the dish on screen is recorded.
  const [chosen, choose] = useState(
    () =>
      (parts.find(({ scope }) => !recorded.has(scope.scope_id)) ?? parts[0])
        .scope.scope_id,
  );
  const [view, setView] = useState<View>("recipe");
  const [options, setOptions] = useState<boolean | null>(null);
  const part = parts.find(({ scope }) => scope.scope_id === chosen) ?? parts[0];
  /** Only what is saved counts. */
  const count = ({ scope, plan: { document } }: Part) => {
    const keys = [
      ...document.ingredients.map(({ id }) =>
        keyOf(scope.scope_id, "ingredient", id!),
      ),
      ...document.steps.map(({ id }) => keyOf(scope.scope_id, "step", id!)),
    ];
    const done = keys.filter((key) => saved.has(key)).length;
    return `${done} of ${keys.length} checked`;
  };
  return (
    <>
      {parts.length > 1 && (
        <Chips label="Dish or batch" wrap>
          {parts.map((each) => (
            <Chip
              key={each.scope.scope_id}
              chosen={each === part}
              onClick={() => choose(each.scope.scope_id)}
            >
              {each.name} · {count(each)}
              {session.state !== "completed" &&
                recorded.has(each.scope.scope_id) &&
                " · Recorded"}
            </Chip>
          ))}
        </Chips>
      )}
      <CookingPart
        key={part.scope.scope_id}
        part={part}
        warnings={session.snapshot.warnings}
        tooManyPaths={!!session.snapshot.expansion.problem}
        {...{ view, options }}
        onView={setView}
        onOptions={setOptions}
        check={(kind, line): LineCheck => {
          const key = keyOf(part.scope.scope_id, kind, line.id!);
          const waiting = pending.includes(key);
          return {
            id: controlId(key),
            checked: waiting && !conflict ? changes[key] : saved.has(key),
            note: !waiting
              ? undefined
              : conflict
                ? `Your change is not saved: ${changes[key] ? "check" : "uncheck"}`
                : "Not saved yet",
            sending: cook.checks.saving,
            held,
            onCheck: active
              ? (checked) => cook.checks.check(key, checked)
              : undefined,
          };
        }}
      >
        {active && recorded.has(part.scope.scope_id) && (
          <p>
            <strong className="font-bold">Recorded.</strong> You can go on
            checking it. That changes no stock.
          </p>
        )}
      </CookingPart>
    </>
  );
}

/** The last thing on the page. It waits for a check that is on its way. */
function Drop({
  cook,
  title,
  recorded,
  active,
  onGone,
}: {
  cook: Cooked;
  title: string;
  /** Some of it is in a cook record already. */
  recorded: boolean;
  active: boolean;
  /** Where the focus goes once the button that asked is gone with the cook. */
  onGone: () => HTMLElement | null;
}) {
  const [asking, setAsking] = useState(false);
  // The question can be closed before the answer comes, so it also stands beside the button.
  const [refused, setRefused] = useState("");
  const { saving } = cook.checks;
  return (
    <>
      {active && (
        <div className="grid justify-items-start gap-1 border-t border-line pt-5">
          <Button
            look="danger"
            disabled={saving}
            focusableWhenDisabled
            aria-describedby="why-not-dropped"
            onClick={() => {
              cook.seenBeforeDrop();
              setRefused("");
              setAsking(true);
            }}
          >
            Drop this cook
          </Button>
          {/* Its room stays, so that a check does not make the page longer. */}
          <p id="why-not-dropped" className="min-h-6 text-sm">
            {saving && "Wait until your check is saved."}
          </p>
          {refused && !asking && <Problem>{refused}</Problem>}
        </div>
      )}
      <DropCook
        name={title}
        recorded={recorded}
        open={asking && active}
        onClose={() => setAsking(false)}
        onDrop={async () => {
          try {
            await cook.abandon();
          } catch (e) {
            setRefused(errorText(e));
            throw e;
          }
        }}
        returnTo={() => (active ? null : onGone())}
      />
    </>
  );
}

/** One cook, from what was pinned when it started. Each check is saved as it is made. */
export function CookSession({
  id,
  onOpenRecipe,
  onList,
  onMissing,
  onEnded,
  onClose,
}: {
  id: string;
  /** Leaves for a recipe, to record a missing time for future cooks. */
  onOpenRecipe: (recipeId: string) => void;
  onList: () => void;
  /** There is no such cook. */
  onMissing: () => void;
  /** It was recorded or dropped, here or on another device. */
  onEnded: () => void;
  onClose: () => void;
}) {
  const cook = useCookSession(id, onMissing);
  const { session: shown, checks, error } = cook;
  const heading = useRef<HTMLHeadingElement>(null);

  const active = shown?.state === "active";
  const ended = !!shown && !active;
  const stillActive = useRef(active);
  stillActive.current = active;
  useEffect(() => {
    if (ended) onEnded();
  }, [ended]); // eslint-disable-line react-hooks/exhaustive-deps
  const wake = useKeepAwake(active);
  useFollowed(id, cook);
  useSteadyPage(shown ? "a cook" : null, "[data-cook-line]");
  const planned = useRef<HTMLHeadingElement>(null);
  useOpenedAt("#schedule", planned, active);
  // Without a cook on screen nothing else asks for it once there is a connection.
  const online = useOnline();
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current && !shown) void cook.load();
    wasOnline.current = online;
  }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  const parts = shown ? partsOf(shown) : [];
  const records = shown?.cook_records ?? [];
  const title =
    shown?.snapshot.meal?.name ??
    shown?.snapshot.dishes.map((dish) => dish.title).join(", ");
  const scopes = parts.map(({ scope }) => scope);
  const names = Object.fromEntries(
    scopes.map((scope) => [scope.scope_id, partName(scopes, scope)]),
  );
  const recordedTitle = shown?.undone
    ? "What was recorded, now undone"
    : "What was recorded";
  const history: ReactNode = !!records.length && (
    <section aria-label={recordedTitle} className="grid gap-4">
      <h2 className="text-xl leading-snug font-bold">{recordedTitle}</h2>
      {records.map(({ id }) => (
        <RecordOf key={id} id={id} names={names} said />
      ))}
    </section>
  );
  const started = shown && (
    <p>
      Started {startedAt(shown.started_at)} by {shown.started_by}. It follows
      the recipes as they were then.
    </p>
  );

  return (
    <section aria-label="Cook">
      <Band title={title ? "Cooking " + title : "Cooking"} titleRef={heading}>
        <div className="flex flex-wrap gap-2 md:justify-self-end">
          {active && (
            <Link
              to={finishOf({ id })}
              className={buttonLook({ look: "main" })}
            >
              Finish
            </Link>
          )}
          <Button onClick={onClose}>Back to recipes</Button>
          <Button onClick={onList}>Cooking now</Button>
        </div>
      </Band>
      <div className="mx-auto grid max-w-page gap-6 px-4 py-5 md:px-6">
        {!shown &&
          (error ? (
            <Failed
              title="This cook could not be loaded"
              onRetry={() => void cook.load()}
            >
              <p>{error}</p>
            </Failed>
          ) : (
            <Loading words="Loading the cook…" />
          ))}
        {shown && !cook.behind && error && <Problem>{error}</Problem>}
        {cook.behind && (
          <Behind cook={cook} onGone={() => focusInPlace(heading.current)} />
        )}
        {shown && ended && <Ended cook={cook} session={shown} />}
        {ended && history}
        {shown && active && (
          <Timers {...{ cook, parts, wake }} session={shown} />
        )}
        {shown && !!parts.length && (
          <Dishes {...{ cook, parts }} session={shown} />
        )}
        {started}
        {shown && active && (
          <div className="-mx-4 -my-3 md:-mx-6">
            <CookSchedule
              {...{ cook, session: shown, parts, names, onOpenRecipe }}
              headingRef={planned}
              onGone={() => focusInPlace(heading.current)}
            />
          </div>
        )}
        {active && history}
        <Drop
          cook={cook}
          title={title ?? "this cook"}
          recorded={!!records.length}
          active={active}
          onGone={() => heading.current}
        />
      </div>
      {active && (
        <UnsavedChecks
          checks={checks}
          describe={(key) => checkInWords(parts, key, checks.changes[key])}
          onGone={(key) => {
            // The top of the page now says what was not saved, so it scrolls there.
            if (!stillActive.current) return focusInView(heading.current);
            // The line is still there unless another dish is on screen.
            const line = window.document.getElementById(controlId(key));
            focusInPlace(line ?? heading.current);
          }}
        />
      )}
    </section>
  );
}
