import type { ReactNode, Ref } from "react";

/** The peach top of a page: its name, what to do there and, if there is one, a picture. */
export function Band({
  title,
  titleRef,
  picture,
  drawn = false,
  children,
}: {
  title: string;
  /** To put the focus on the title, once what had it is gone. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** A drawing or a photo. Without `alt` text only if the title says the same. */
  picture?: ReactNode;
  /** The picture is a drawing. On a phone it is small and leaves by the corner, above the title. */
  drawn?: boolean;
  children?: ReactNode;
}) {
  return (
    <header data-ui className="border-b border-line bg-band">
      <div className="mx-auto max-w-page md:flex md:items-stretch md:justify-between md:gap-6 md:px-6">
        {picture && (
          <div
            className={
              "overflow-hidden md:order-2 md:h-auto md:max-h-72 md:w-96 md:flex-none " +
              (drawn ? "max-md:h-32" : "h-52")
            }
          >
            <div
              className={
                drawn
                  ? "max-md:-mt-9 max-md:-mr-6 max-md:ml-auto max-md:w-44"
                  : "h-full"
              }
            >
              {picture}
            </div>
          </div>
        )}
        <div
          className={
            "grid flex-1 gap-3 px-4 pb-5 md:px-0 md:pt-7 md:pb-7 " +
            (picture && drawn ? "" : "pt-5 ") +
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
