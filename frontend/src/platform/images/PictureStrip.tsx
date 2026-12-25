import { useEffect, useRef } from "react";
import type { Region } from "../pageReading";

/** How far the local model's boxes can be from the words, as a share of the page height. The worst seen is 0.077. */
const DRIFT = 0.1;

/** The rows of the page to look in for the words a model placed at `region`, as fractions from the top. */
export const rowsAround = ({ top, bottom }: Region) => ({
  top: Math.max(0, top - DRIFT),
  bottom: Math.min(1, bottom + DRIFT),
});

const percent = (value: number) => value * 100 + "%";

/**
 * The page around a box the model drew, over the full width. The box itself is not shown, because it
 * can sit on other words.
 */
export function PictureStrip({
  url,
  size,
  region,
  alt,
}: {
  url: string;
  size: { width: number; height: number };
  region: Region;
  alt: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const { left, right } = region;
  // A narrow screen shows only a part of the strip. Start with the box in the middle, or at its first words.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const all = node.scrollWidth;
    node.scrollLeft = Math.min(
      ((left + right) * all - node.clientWidth) / 2,
      left * all - 16,
    );
  }, [left, right]);
  const { top, bottom } = rowsAround(region);
  const down = bottom - top;
  const aspect = size.width / (down * size.height);
  return (
    <div
      ref={scroller}
      className="overflow-x-auto rounded-lg border border-line"
      style={{ maxWidth: `min(${size.width}px, ${80 * aspect}vh)` }}
    >
      {/* Wide enough to tell ½ from ¼ on a phone. The strip scrolls, not the page. */}
      <div
        role="img"
        aria-label={alt}
        className="relative min-w-144 overflow-hidden"
        style={{ aspectRatio: String(aspect) }}
      >
        <img
          src={url}
          alt=""
          className="absolute left-0 w-full max-w-none"
          style={{ height: percent(1 / down), top: percent(-top / down) }}
        />
      </div>
    </div>
  );
}
