import type { ReactNode, Ref } from "react";

/** The peach top of a page: its name, what to do there and, if there is one, a picture. */
export function Band({
  title,
  titleRef,
  picture,
  drawn = false,
  whole = false,
  over,
  children,
}: {
  title: string;
  /** To put the focus on the title, once what had it is gone. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** A drawing or a photo. Without `alt` text only if the title says the same. */
  picture?: ReactNode;
  /** The picture is a drawing. On a phone it leaves by the corner, beside the title. */
  drawn?: boolean;
  /** Something 16:9 in the room of a drawing, such as a photo that is known late. Nothing cuts it. */
  whole?: boolean;
  /** A few quiet words above the title, such as where it comes from. */
  over?: string;
  children?: ReactNode;
}) {
  return (
    <header data-ui className="relative border-b border-line bg-band">
      <div
        className={
          !picture || drawn
            ? "relative mx-auto max-w-page md:flex md:items-stretch md:justify-between md:gap-6 md:px-6"
            : // The words and the photo share one cell, which is as high as the higher one.
              "md:grid"
        }
      >
        {picture && (
          <div
            className={
              "overflow-hidden " +
              (drawn
                ? "max-md:pointer-events-none max-md:absolute max-md:inset-x-0 max-md:top-0 max-md:h-37 md:order-2 md:max-h-72 md:w-96 md:max-w-2/5 md:flex-none"
                : // A photo is whole on every screen, and goes to the edge.
                  "aspect-16/9 md:col-start-1 md:row-start-1 md:w-11/25 md:max-w-160 md:self-start md:justify-self-end")
            }
          >
            <div
              className={
                drawn
                  ? "max-md:ml-auto " +
                    (whole
                      ? "max-md:w-44"
                      : "max-md:-mt-14 max-md:-mr-14 max-md:w-3/5 max-md:max-w-55")
                  : "h-full"
              }
            >
              {picture}
            </div>
          </div>
        )}
        <div
          className={
            "relative grid gap-3 px-4 pb-5 md:pt-7 md:pb-7 " +
            (picture && !drawn
              ? "md:col-start-1 md:row-start-1 md:mx-auto md:w-full md:max-w-page md:grid-cols-[minmax(0,13fr)_12fr] md:px-6 md:*:col-start-1 "
              : "flex-1 md:px-0 ") +
            (picture && drawn ? "pt-28 " : "pt-5 ") +
            // Without a picture, what to do sits beside the name on a desktop.
            (picture
              ? "content-start"
              : "md:grid-cols-2 md:items-center md:gap-6")
          }
        >
          {over && (
            <p
              className={
                "justify-self-start text-sm text-quiet wrap-anywhere " +
                // Room for the drawing here too.
                (picture && drawn ? "max-md:mr-38 " : "") +
                (picture ? "" : "md:col-span-2 md:-mb-5")
              }
            >
              {over}
            </p>
          )}
          <h1
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            className={
              "leading-title font-heavy tracking-title " +
              // Beside the float of a drawing, a balanced title can run out of the screen.
              (picture && drawn ? "md:text-balance " : "text-balance ") +
              (picture ? "text-hero" : "text-title") +
              // Its first line leaves room for the drawing, and the others go below it.
              (picture && drawn
                ? " max-md:before:float-right max-md:before:h-9 max-md:before:w-38 max-md:before:content-['']"
                : "")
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
