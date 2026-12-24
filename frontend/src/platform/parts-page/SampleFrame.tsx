import type { ReactNode } from "react";

const PLACES = ["Recipes", "Meals", "Shopping", "Stock"];

const Places = ({ className }: { className: string }) => (
  <nav data-ui aria-label="Pages" className={className}>
    {PLACES.map((place) => (
      <a
        key={place}
        href="?page=recipes"
        aria-current={place === "Recipes" ? "page" : undefined}
        className="flex min-h-11 items-center px-1 font-medium underline-offset-8 decoration-3 hover:underline aria-[current]:font-bold aria-[current]:underline"
      >
        {place}
      </a>
    ))}
  </nav>
);

/** Stands in for the menu, which comes with U03A. */
export function SampleFrame({ children }: { children: ReactNode }) {
  return (
    <div data-ui className="flex min-h-dvh flex-col">
      <div className="flex items-center gap-7 bg-band px-4 py-1 md:px-10 md:py-2">
        <b className="py-2 text-xl font-bold">Stockpot</b>
        <Places className="flex gap-4 max-md:hidden" />
        <a
          href="?"
          className="ml-auto flex min-h-11 items-center underline-offset-8 hover:underline"
        >
          All parts
        </a>
      </div>
      <main className="flex-1">{children}</main>
      <Places className="sticky bottom-0 flex flex-wrap justify-between border-t border-line bg-page px-4 py-1 md:hidden" />
    </div>
  );
}
