const Bar = ({ size }: { size: string }) => (
  <div className={"bg-line motion-safe:animate-wait " + size} />
);

/** Stands where the questions come, down past the end of the screen: the faces, and rows below them. */
export const Outline = () => (
  <div className="grid max-h-dvh min-h-dvh content-start gap-5 overflow-hidden">
    <p role="status" className="text-quiet">
      Loading this cook…
    </p>
    <div aria-hidden="true" className="grid gap-8">
      <div className="grid grid-cols-3 gap-2 md:gap-3.5">
        {[1, 2, 3].map((each) => (
          <Bar key={each} size="h-32 rounded-xl" />
        ))}
      </div>
      {Array.from({ length: 12 }, (_, row) => (
        <div key={row} className="grid gap-3">
          <Bar size="h-6 w-7/12 rounded-md" />
          <Bar size="h-11 w-full rounded-md" />
        </div>
      ))}
    </div>
  </div>
);
