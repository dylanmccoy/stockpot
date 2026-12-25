import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Link,
  NavLink,
  useLocation,
  useNavigationType,
} from "react-router-dom";
import type { CookSessionSummary } from "../cookSessionApi";
import { dinnerName } from "../mealApi";
import { Bar } from "../parts/Bar";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { Toaster } from "../parts/Toast";
import { SavedToasts } from "../recipes/SavedToast";
import { useLeftToBuy } from "../shopping/ShoppingList";
import { useMedia } from "../useMedia";
import { PageFault } from "./PageFault";
import { useLoad } from "./useLoad";
import { useOnline } from "./useOnline";
import { useVisit } from "./visit";

const PLACES = [
  ["Recipes", "/recipes"],
  ["Meals", "/meals"],
  ["Shopping", "/shopping"],
  ["Stock", "/stock"],
];

const MenuLink = ({
  name,
  address,
  count,
  className = "",
}: {
  name: string;
  address: string;
  /** How many things there are to buy. */
  count?: number | null;
  className?: string;
}) => (
  <NavLink
    to={address}
    aria-label={count ? `${name}, ${count} to buy` : undefined}
    className={
      "flex min-h-11 items-center px-1 font-medium underline-offset-8 decoration-3 hover:underline aria-[current]:font-bold aria-[current]:underline " +
      className
    }
  >
    {name}
    {!!count && (
      // The inner box keeps the line under the name from going on under the number. The number is
      // drawn by the style, because the words of a link have to stand in its name as they are.
      <span className="ml-1.5">
        <span
          data-count={count}
          className="inline-flex h-6 min-w-6 items-center justify-center rounded-round bg-notice px-2 text-sm font-bold before:content-[attr(data-count)] md:bg-card"
        />
      </span>
    )}
  </NavLink>
);

function Places({ className }: { className: string }) {
  const left = useLeftToBuy();
  return (
    <nav data-ui aria-label="Pages" className={className}>
      {PLACES.map(([name, address]) => (
        <MenuLink
          key={address}
          name={name}
          address={address}
          count={address === "/shopping" ? left : null}
        />
      ))}
    </nav>
  );
}

/**
 * What the household cooks. It looks again on each page change, when the cook on screen ends and
 * on "Retry connection", so that button always asks the server something.
 */
function useCooks() {
  const { key } = useLocation();
  const { looks } = useVisit();
  return useLoad(
    async (read) => {
      const reply = await read<{ cook_sessions: CookSessionSummary[] }>(
        "/cook-sessions",
      );
      return reply?.cook_sessions ?? null;
    },
    { key: key + " " + looks },
  ).data;
}

/** Shows while the household cooks something. U10 replaces it. */
function ResumeCooking({ cooks }: { cooks: CookSessionSummary[] | null }) {
  if (!cooks?.length) return null;
  const [first, ...others] = cooks;
  return (
    <Bar label="Cooking now">
      <p>
        {others.length
          ? cooks.length + " cooks are open"
          : "Cooking " + dinnerName(first.meal_name, first.dish_titles)}
      </p>
      <Link to="/cooking" className={buttonLook({ look: "bar" })}>
        Resume cooking
      </Link>
    </Bar>
  );
}

function CutOff() {
  const { lookAgain } = useVisit();
  return (
    <Card
      tone="notice"
      role="status"
      className="m-4 flex flex-wrap items-center gap-x-4 gap-y-2 p-4"
    >
      <p>
        Connection interrupted. Loaded content remains available. Unsaved
        changes are unsynced.
      </p>
      <Button onClick={lookAgain}>Retry connection</Button>
    </Card>
  );
}

/** Keeps a control that gets the focus, and the messages, from hiding the menu at the bottom or behind it. */
function useRoomBelow() {
  const bottom = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = bottom.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const measured = new ResizeObserver(() => {
      root.style.scrollPaddingBottom = node.offsetHeight + "px";
      root.style.setProperty("--below", node.offsetHeight + "px");
    });
    measured.observe(node);
    return () => {
      measured.disconnect();
      root.style.scrollPaddingBottom = "";
      root.style.removeProperty("--below");
    };
  }, []);
  return bottom;
}

const BELOW = "page-below";
/** Puts what a page keeps in view right above the menu. */
export function Below({ children }: { children: ReactNode }) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setBox(document.getElementById(BELOW)), []);
  return box && createPortal(children, box);
}

/** What stays around every page: the menu, a cook that runs, a lost connection and messages. */
export function Frame({ children }: { children: ReactNode }) {
  const { kitchenFor, cutOff } = useVisit();
  const { key, pathname } = useLocation();
  const opened = useNavigationType() !== "POP";
  // As theme.css sets `md:`.
  const desktop = useMedia("(min-width: 44rem)");
  const offline = !useOnline();
  const bottom = useRoomBelow();
  const cooks = useCooks();
  // A new page starts at its top. For Back and Forward the browser remembers the place.
  useLayoutEffect(() => {
    if (opened) window.scrollTo(0, 0);
  }, [pathname, opened]);
  const kitchen = kitchenFor !== null;
  return (
    // Paper needs plain blocks to divide.
    <div className="flex min-h-dvh flex-col print:block">
      {!kitchen && (
        <header
          data-ui
          className="flex flex-wrap items-center gap-x-7 bg-band px-4 py-1 md:px-10 md:py-2 print:hidden"
        >
          <Link
            to="/recipes"
            className="flex min-h-11 items-center text-xl font-bold"
          >
            Stockpot
          </Link>
          {desktop && <Places className="flex flex-wrap gap-x-4" />}
          <MenuLink name="Settings" address="/settings" className="ml-auto" />
        </header>
      )}
      {(offline || cutOff) && <CutOff />}
      <div className="flex-1">
        <SavedToasts>
          <PageFault at={key}>{children}</PageFault>
        </SavedToasts>
      </div>
      <div
        ref={bottom}
        data-stays
        className="sticky bottom-0 z-10 print:hidden"
      >
        <div id={BELOW} />
        {!kitchen && (
          <>
            <ResumeCooking cooks={cooks} />
            {!desktop && (
              <Places className="flex flex-wrap justify-between border-t border-line bg-page px-4 py-1" />
            )}
          </>
        )}
      </div>
      <Toaster />
    </div>
  );
}
