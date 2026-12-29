import { Menu as BaseMenu } from "@base-ui/react/menu";
import {
  useEffect,
  useReducer,
  useRef,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";

/** Base UI measures with numbers. By itself it keeps 5 px from the edge, and here from the insets. */
function Place({ children }: { children: ReactNode }) {
  // It is here only while the menu is open. A phone that is turned has other insets.
  const [, readAgain] = useReducer((times: number) => times + 1, 0);
  useEffect(() => {
    window.addEventListener("resize", readAgain);
    return () => window.removeEventListener("resize", readAgain);
  }, []);
  const style = getComputedStyle(document.documentElement);
  const from = (side: string) =>
    5 + (parseFloat(style.getPropertyValue("--spacing-edge-" + side)) || 0);
  return (
    <BaseMenu.Positioner
      sideOffset={4}
      align="end"
      collisionPadding={{
        top: from("top"),
        right: from("right"),
        bottom: from("bottom"),
        left: from("left"),
      }}
      className="z-50"
    >
      {children}
    </BaseMenu.Positioner>
  );
}

/**
 * Things to do that are not worth a button each. Give the trigger a name. The focus goes back to
 * it, unless the choice has put the focus somewhere else on the page.
 */
export function Menu({
  trigger,
  children,
}: {
  trigger: ReactElement;
  children: ReactNode;
}) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <Place>
          <BaseMenu.Popup
            data-ui
            ref={popup}
            finalFocus={() => {
              const now = document.activeElement;
              return (
                !now || now === document.body || !!popup.current?.contains(now)
              );
            }}
            className="max-h-(--available-height) max-w-(--available-width) overflow-y-auto rounded-lg border border-edge bg-raised p-1 shadow-raised motion-safe:transition motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:opacity-0"
          >
            {children}
          </BaseMenu.Popup>
        </Place>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export function MenuItem(
  props: Omit<ComponentProps<typeof BaseMenu.Item>, "className">,
) {
  return (
    <BaseMenu.Item
      {...props}
      className="flex min-h-11 cursor-pointer items-center rounded-md px-3 data-disabled:cursor-not-allowed data-disabled:text-quiet data-disabled:line-through data-highlighted:bg-hover data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-focus"
    />
  );
}
