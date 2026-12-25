import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ComponentProps, ReactElement, ReactNode } from "react";

/** Things to do that are not worth a button each. Give the trigger a name. */
export function Menu({
  trigger,
  returnTo,
  children,
}: {
  trigger: ReactElement;
  /** Where the focus goes after closing, if not back to the trigger. Null means back. */
  returnTo?: () => HTMLElement | null;
  children: ReactNode;
}) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} align="end" className="z-50">
          <BaseMenu.Popup
            data-ui
            finalFocus={returnTo && (() => returnTo() ?? true)}
            className="max-h-(--available-height) max-w-(--available-width) min-w-48 overflow-y-auto rounded-lg border border-edge bg-raised p-1 shadow-raised motion-safe:transition motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:opacity-0"
          >
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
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
