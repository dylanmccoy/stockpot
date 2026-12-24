import type { ReactNode, Ref } from "react";

/** The peach top of a page: its name, what to do there and, if there is one, a picture. */
export function Band({
  title,
  titleRef,
  picture,
  children,
}: {
  title: string;
  /** To put the focus on the title, once what had it is gone. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** A drawing or a photo. Without `alt` text only if the title says the same. */
  picture?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header data-ui className="border-b border-line bg-band">
      <div className="mx-auto max-w-page md:flex md:items-stretch md:justify-between md:gap-6 md:px-6">
        {picture && (
          <div className="h-52 overflow-hidden md:order-2 md:h-auto md:max-h-72 md:w-96 md:flex-none">
            {picture}
          </div>
        )}
        <div
          className={
            "grid flex-1 gap-3 px-4 py-5 md:px-0 md:py-7 " +
            // Without a picture, what to do sits beside the name on a desktop.
            (picture
              ? "content-start"
              : "md:grid-cols-2 md:items-center md:gap-6")
          }
        >
          <h1
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            className={
              "leading-title font-heavy tracking-title text-balance " +
              (picture ? "text-hero" : "text-title")
            }
          >
            {title}
          </h1>
          {children}
        </div>
      </div>
    </header>
  );
}
