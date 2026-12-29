import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Pot } from "../dish/Pot";
import { dinnerName } from "../mealApi";
import { Button, buttonLook } from "../parts/Button";
import { Menu, MenuItem } from "../parts/Menu";
import { focusInPlace } from "../steadyPage";
import { errorText } from "../usePanelRequest";
import { useOnline } from "../pages/useOnline";
import { useFocusLost } from "../useFocusLost";
import { EmptyRoom, useLeaves, useRooms } from "../useRooms";
import { useTurned } from "../useTurned";
import {
  finishOf,
  hasEnded,
  pageOf,
  secondsLeft,
  type Cook,
  type CookTimer,
} from "./cooks";
import { DropCook } from "./DropCook";
import { agoInWords, clockTime } from "./time";
import { useCooking, useSeconds, type TimerAction } from "./useCooking";

/** What a press on a timer has not done yet, as far as this device knows. */
const NOT_YET: Record<TimerAction, string> = {
  acknowledge: "Not stopped yet",
  pause: "Not paused yet",
  resume: "Not resumed yet",
  cancel: "Not cancelled yet",
};

/**
 * When a button of the bar goes with the focus on it, the focus goes to the bar, or to the title of
 * the page once nothing cooks. That shows only after the bar itself has gone.
 */
const keepFocus = () =>
  void setTimeout(() => {
    const now = document.activeElement;
    if (now && now !== document.body) return;
    const bar = document.querySelector<HTMLElement>("[data-cook-bar]");
    const title = document.querySelector<HTMLElement>("h1, main h2");
    if (!bar && title) title.tabIndex = -1;
    focusInPlace(bar ?? title);
  });

/** The bar itself can have the focus when it goes. */
const leaving = (bar: HTMLElement | null) => () => {
  if (bar?.contains(document.activeElement)) keepFocus();
};

/** One timer: how long it still takes, or that it is done until someone stops it. */
function TimerChip({
  cook,
  timer,
  leave,
}: {
  cook: Cook;
  timer: CookTimer;
  leave: ReturnType<typeof useRooms>["leave"];
}) {
  const { now, changeTimer } = useCooking();
  const { label, duration_seconds } = timer;
  const ended = hasEnded(timer, now());
  const paused = timer.deadline_at === null;
  // One that had ended before this page saw it is no news.
  const [pops, setPops] = useState(!ended);
  const left = secondsLeft(timer, now());
  const [open, setOpen] = useState<TimerAction | null>(null);
  const [lost, setLost] = useState<TimerAction | null>(null);
  // Stop comes where the running timer was.
  const justTurned = useTurned(ended ? "done" : "going");
  const press = async (action: TimerAction) => {
    if (justTurned()) return;
    setOpen(action);
    setLost(null);
    const settled = await changeTimer(cook, timer, action);
    setOpen(null);
    setLost(settled ? null : action);
  };
  // Stop silences this device before the server knows, so it says that the others still ring.
  const waiting = lost ?? (open === "acknowledge" ? open : null);

  // Its button goes with it, and the next key should not start at the top of the page.
  const row = useFocusLost<HTMLLIElement>(keepFocus);
  useLeaves(timer.id, row, leave);
  useLayoutEffect(() => {
    // Only the bar scrolls. The page stays where the cook reads.
    const chip = row.current;
    const bar = chip?.closest("[data-cook-bar]");
    if (!ended || !chip || !bar) return;
    const show = () => {
      const at = chip.getBoundingClientRect();
      const box = bar.getBoundingClientRect();
      if (at.top < box.top || at.bottom > box.bottom)
        bar.scrollTop += at.top - box.top;
    };
    show();
    // Another button at the bottom of the page can leave the bar less room.
    if (typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(show);
    resized.observe(bar);
    return () => resized.disconnect();
  }, [ended, row]);

  // As wide as either of the two, unless large text leaves too little room.
  const beside = "text-xs @min-[17rem]:min-w-28";
  return (
    <li
      ref={row}
      className={
        "max-w-full rounded-lg " +
        (ended
          ? "flex flex-wrap items-center gap-x-3 bg-bar-accent py-1 pr-1 pl-3 text-bar"
          : "")
      }
    >
      {ended ? (
        <>
          <Pot
            does={pops ? "pop" : undefined}
            onRest={() => setPops(false)}
            // Large text on a phone needs the whole line, so the pot goes beside Stop.
            className="w-9 @max-[17rem]:order-1"
          />
          <div className="@max-[17rem]:basis-full">
            <p role="alert" className="leading-snug font-bold">
              {label} is done
            </p>
            {/* In one place, so that no other button moves while the press is on its way. */}
            {waiting ? (
              <p role="status" className={beside + " font-semibold"}>
                {NOT_YET[waiting]}
              </p>
            ) : (
              <p className={beside}>{agoInWords(-left)}</p>
            )}
          </div>
          <button
            type="button"
            aria-label={"Stop " + label}
            onClick={() => void press("acknowledge")}
            className="presses min-h-11 min-w-11 rounded-lg bg-bar px-5 @max-[17rem]:order-1 py-2 font-semibold text-on-bar motion-safe:transition"
          >
            Stop
          </button>
        </>
      ) : (
        <Menu
          trigger={
            <button
              type="button"
              className="presses relative min-h-11 max-w-full rounded-lg bg-bar-button px-3 py-1 text-left motion-safe:transition"
            >
              <span
                aria-hidden
                className="absolute inset-0 overflow-hidden rounded-lg"
              >
                <span
                  className="block h-full bg-on-bar/25"
                  style={{
                    width:
                      Math.min(
                        100,
                        Math.max(0, 100 - (left / duration_seconds) * 100),
                      ) + "%",
                  }}
                />
              </span>
              <span className="relative block text-xs">{label}</span>{" "}
              <span className="relative block text-lg leading-snug font-bold tabular-nums">
                {clockTime(Math.max(0, left))}
                {paused && " · paused"}
              </span>
            </button>
          }
        >
          <MenuItem onClick={() => void press(paused ? "resume" : "pause")}>
            {paused ? "Resume" : "Pause"}
          </MenuItem>
          <MenuItem onClick={() => void press("cancel")}>
            Cancel this timer
          </MenuItem>
        </Menu>
      )}
      {!ended && waiting && (
        <p role="status" className="order-2 basis-full text-xs font-semibold">
          {NOT_YET[waiting]}
        </p>
      )}
    </li>
  );
}

/** Nobody has touched this cook for long, so the bar asks once for the whole household. */
function Forgotten({ cook, name }: { cook: Cook; name: string }) {
  const { stillCooking, drop } = useCooking();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  // The question goes with the cook, so it cannot give the focus back itself.
  const asked = useRef(asking);
  asked.current = asking;
  useLayoutEffect(
    () => () => {
      if (asked.current) keepFocus();
    },
    [],
  );
  const buttons = useFocusLost<HTMLDivElement>(keepFocus);
  const still = async () => {
    setBusy(true);
    setError("");
    try {
      await stillCooking(cook);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="grow basis-40 font-bold">Still cooking {name}?</p>
      <div ref={buttons} className="flex flex-wrap gap-2">
        <Button
          look="bar"
          busy={busy && "Saving…"}
          onClick={() => void still()}
        >
          Still cooking
        </Button>
        <Link to={finishOf(cook)} className={buttonLook({ look: "bar" })}>
          Finish
        </Link>
        <Button
          look="bar"
          onClick={() => {
            setError("");
            setAsking(true);
          }}
        >
          Drop it
        </Button>
      </div>
      {error && (
        <p role="alert" className="basis-full font-semibold">
          {error}
        </p>
      )}
      <DropCook
        name={name}
        recorded={cook.parts.some((part) => part.recorded)}
        open={asking}
        onClose={() => setAsking(false)}
        onDrop={async () => {
          try {
            await drop(cook);
          } catch (e) {
            // The question says so itself while it is open.
            if (!asked.current) setError(errorText(e));
            throw e;
          }
        }}
      />
    </>
  );
}

function CookRow({ cook, ringing }: { cook: Cook; ringing: boolean }) {
  const { rows, leave } = useRooms(
    cook.timers.map(({ id }) => id),
    ringing,
  );
  const name = dinnerName(cook.meal_name, cook.dish_titles);
  const dishes = cook.parts.filter((part) => !part.batch_id);
  const to =
    dishes.length === 1
      ? "/recipes/" + encodeURIComponent(dishes[0].recipe_id)
      : pageOf(cook);
  return (
    <li className="@container flex flex-wrap items-center gap-x-4 gap-y-2 py-1.5">
      {cook.forgotten ? (
        <Forgotten cook={cook} name={name} />
      ) : (
        <Link
          to={to}
          className="grid min-h-11 grow basis-40 content-center rounded-md"
        >
          <span className="text-xs text-bar-accent">Cooking</span>{" "}
          <span className="leading-snug font-bold underline-offset-4 hover:underline">
            {name}
          </span>
        </Link>
      )}
      {!!rows.length && (
        <ul
          data-rooms
          aria-label={"Timers of " + name}
          className="flex max-w-full flex-wrap items-center gap-2"
        >
          {rows.map(({ id, room }) =>
            room ? (
              <EmptyRoom key={id} room={room} />
            ) : (
              <TimerChip
                key={id}
                cook={cook}
                timer={cook.timers.find((timer) => timer.id === id)!}
                leave={leave}
              />
            ),
          )}
        </ul>
      )}
    </li>
  );
}

/**
 * What the household cooks, at the bottom of every page, newest first. It scrolls in itself once it
 * would take more than half of the screen. It is a list of its own and not a `Bar`, which has one row.
 */
export function CookBar() {
  const { cooks, old, sound, now } = useCooking();
  const online = useOnline();
  useSeconds(!!cooks?.some((cook) => cook.timers.length));
  if (!cooks?.length) return null;
  // The bar ends at the bottom of the screen, so what goes from one row moves all that is above it.
  const ringing = cooks.some((cook) =>
    cook.timers.some((timer) => hasEnded(timer, now())),
  );
  return (
    <section
      ref={leaving}
      data-ui
      data-cook-bar
      tabIndex={-1}
      aria-label="Cooking now"
      // A page with a bar at its top too, such as the editor, needs the room between for its fields.
      className="relative max-h-[50dvh] min-h-12 max-md:in-[body:has([data-top-bar])]:max-h-[max(3rem,calc(35dvh-6rem))] overflow-y-auto overscroll-contain border-t border-bar-edge bg-bar px-3 py-1 text-on-bar bleeds-bar md:px-10"
    >
      {old && (
        <p role="status" className="py-1 text-sm">
          {online ? "No answer" : "No connection"}, so this may be out of date.
          Timers go on.
        </p>
      )}
      {sound === "blocked" && (
        // Any press in the app turns it on, and so does this one.
        <Button look="bar" className="my-1">
          Tap to turn on sound
        </Button>
      )}
      {sound === "none" && (
        <p className="py-1 text-sm">
          This browser cannot make a sound, so look at your timers.
        </p>
      )}
      <ul className="divide-y divide-on-bar/20">
        {cooks.map((cook) => (
          <CookRow key={cook.id} cook={cook} ringing={ringing} />
        ))}
      </ul>
    </section>
  );
}
