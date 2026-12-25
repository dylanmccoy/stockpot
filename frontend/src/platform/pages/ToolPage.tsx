import type { ReactNode, Ref } from "react";
import { Band } from "../parts/Band";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { usePageTitle } from "./address";

/** A page that is one technical tool under its title. Put `DevPage` around it. */
export function ToolPage({
  title,
  titleRef,
  children,
}: {
  title: string;
  titleRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  useDeviceTheme();
  usePageTitle(title);
  return (
    <main data-ui>
      <Band title={title} titleRef={titleRef} />
      <div className="mx-auto grid max-w-page gap-4 px-4 py-5 wrap-anywhere md:px-6">
        {children}
      </div>
    </main>
  );
}
