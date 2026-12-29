import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Link,
  NavLink,
  useLocation,
  useNavigationType,
} from "react-router-dom";
import { CookBar } from "../cooking/CookBar";
import { Button } from "../parts/Button";
import { followPage } from "../parts/closeRequests";
import { Toaster } from "../parts/Toast";
import { SavedToasts } from "../recipes/SavedToast";
import { useLeftToBuy } from "../shopping/ShoppingList";
import { NewVersion } from "../updates/NewVersion";
import { useMedia } from "../useMedia";
import { PageFault } from "./PageFault";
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
 * Says that the connection is lost, above what stays at the bottom. There it moves nothing of the
 * page when it comes. `onRoom` hears how high it is.
 */
function CutOff({ onRoom }: { onRoom: (height: number) => void }) {
  const { lookAgain } = useVisit();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => onRoom(box.current!.offsetHeight), [onRoom]);
  return (
    <div
      ref={box}
      data-ui
      role="status"
      // With large text it scrolls, so that the timers and the menu keep their room.
      className="relative flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 overflow-y-auto overscroll-contain border-t border-line bg-notice px-4 py-2 bleeds-notice md:px-10"
    >
      <p>
        Connection interrupted. Loaded content remains available. Unsaved
        changes are unsynced.
      </p>
      <Button onClick={lookAgain}>Retry connection</Button>
    </div>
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
    // The room for the edge of an iPhone is a padding.
    measured.observe(node, { box: "border-box" });
    // Of a text box that is reached with Tab, a browser brings only the line with the cursor in view.
    const whole = ({ target }: FocusEvent) => {
      if (target instanceof HTMLTextAreaElement && root.dataset.keys === "")
        target.scrollIntoView({ block: "nearest" });
    };
    document.addEventListener("focusin", whole);
    return () => {
      measured.disconnect();
      document.removeEventListener("focusin", whole);
      root.style.scrollPaddingBottom = "";
      root.style.removeProperty("--below");
    };
  }, []);
  return bottom;
}

const BELOW = "page-below";
/** Puts what a page keeps in view above the menu and what is cooked. */
export function Below({ children }: { children: ReactNode }) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setBox(document.getElementById(BELOW)), []);
  return box && createPortal(children, box);
}

/**
 * Covers what scrolls under the clock of an iPhone, below the header. A bar that stays at the top
 * stands below it. Put it before what it covers, in a box that is as high as the page.
 */
export const UnderClock = () => (
  <div
    data-ui
    className="fixed inset-x-0 top-0 z-10 h-edge-top bg-page print:hidden"
  />
);

/** What stays around every page: the menu, what is cooked, a lost connection, a new version and messages. */
export function Frame({ children }: { children: ReactNode }) {
  const { kitchenFor, cutOff } = useVisit();
  const { key, pathname } = useLocation();
  const opened = useNavigationType() !== "POP";
  // As theme.css sets `md:`.
  const desktop = useMedia("(min-width: 44rem)");
  const offline = !useOnline();
  const bottom = useRoomBelow();
  // A new page starts at its top. For Back and Forward the browser remembers the place.
  useLayoutEffect(() => {
    if (opened) window.scrollTo(0, 0);
  }, [pathname, opened]);
  useEffect(followPage, [key]);
  const kitchen = kitchenFor !== null;
  const interrupted = offline || cutOff;
  // At the end of a page, taking the box away would pull the page down. Its room stays until the next page.
  const [kept, setKept] = useState({ key, room: 0 });
  const onRoom = useCallback((room: number) => setKept({ key, room }), [key]);
  return (
    // Paper needs plain blocks to divide.
    <div
      data-frame
      className="flex min-h-dvh flex-col pr-edge-right pl-edge-left print:block"
    >
      <UnderClock />
      {!kitchen && (
        <header
          data-ui
          className="relative z-20 flex flex-wrap items-center gap-x-7 bg-band px-4 pt-[calc(--spacing(1)+var(--spacing-edge-top))] pb-1 md:px-10 md:pt-[calc(--spacing(2)+var(--spacing-edge-top))] md:pb-2 print:hidden"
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
      {kitchen && <div className="h-edge-top flex-none" />}
      <div className="flex-1">
        <SavedToasts>
          <PageFault at={key}>{children}</PageFault>
        </SavedToasts>
      </div>
      {!interrupted && kept.key === key && (
        <div className="print:hidden" style={{ height: kept.room }} />
      )}
      <div
        ref={bottom}
        data-stays
        // With large text the timers give way first, because they scroll. The menu always stays.
        // Below them all is the room for the line of an iPhone, once. With nothing in it, a press goes through.
        className="pointer-events-none sticky bottom-0 z-10 flex max-h-[75dvh] flex-col justify-end pb-edge-bottom *:pointer-events-auto print:hidden"
      >
        {interrupted && <CutOff onRoom={onRoom} />}
        <NewVersion hidden={kitchen || interrupted} />
        <div id={BELOW} className="relative shrink-0" />
        <CookBar />
        {!kitchen && !desktop && (
          <Places className="relative flex shrink-0 flex-wrap justify-between border-t border-line bg-page px-4 py-1 bleeds-page" />
        )}
      </div>
      <Toaster />
    </div>
  );
}
