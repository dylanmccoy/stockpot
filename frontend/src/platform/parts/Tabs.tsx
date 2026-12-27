import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ComponentProps } from "react";

/**
 * Views of the same thing. Put it around both the TabList and the TabPanels, which may be far
 * apart. It keeps the choice from `defaultValue`, or takes `value` and `onValueChange`.
 */
export function Tabs(
  props: Omit<ComponentProps<typeof BaseTabs.Root>, "className" | "render">,
) {
  return <BaseTabs.Root data-ui {...props} />;
}

/** Arrow keys move between the tabs. */
export function TabList({
  label,
  tabs,
}: {
  label: string;
  tabs: Array<{ value: string; name: string }>;
}) {
  return (
    <BaseTabs.List
      data-ui
      activateOnFocus
      aria-label={label}
      className="flex w-fit max-w-full flex-wrap rounded-xl border border-edge bg-card p-1 text-ink"
    >
      {tabs.map(({ value, name }) => (
        <BaseTabs.Tab
          key={value}
          value={value}
          className="min-h-11 rounded-lg px-4 font-semibold not-data-active:hover:bg-hover data-active:bg-ink data-active:text-page data-active:underline data-active:decoration-2 data-active:underline-offset-4 presses motion-safe:transition"
        >
          {name}
        </BaseTabs.Tab>
      ))}
    </BaseTabs.List>
  );
}

export function TabPanel(
  props: Omit<ComponentProps<typeof BaseTabs.Panel>, "className" | "render">,
) {
  // Without its own rule both would show for one frame, and everything below would move.
  return (
    <BaseTabs.Panel data-ui {...props} className="data-ending-style:hidden" />
  );
}
