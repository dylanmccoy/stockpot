import { useEffect, useRef, useState } from "react";
import "./StoredPicture.css";

/** A box on the picture, as fractions of its width and height. */
export type Region = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

/** A URL for a blob that does not outlive the component. */
export function usePictureUrl(image: Blob | null) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!image) return;
    const next = URL.createObjectURL(image);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  return image ? url : undefined;
}

const percent = (value: number) => value * 100 + "%";

/** The whole picture, with a numbered box over each of `marks`. */
export function Picture({
  image,
  alt,
  marks = [],
  onError,
}: {
  image: Blob;
  alt: string;
  marks?: Region[];
  onError?: () => void;
}) {
  const url = usePictureUrl(image);
  if (!url) return null;
  return (
    <div className="stored-picture">
      <img src={url} alt={alt} onError={onError} />
      {marks.map((region, i) => (
        <span
          key={i}
          aria-hidden="true"
          className="picture-mark"
          style={{
            left: percent(region.left),
            top: percent(region.top),
            width: percent(region.right - region.left),
            height: percent(region.bottom - region.top),
          }}
        >
          <b>{i + 1}</b>
        </span>
      ))}
    </div>
  );
}

/** How far the local model's boxes can be from the words, as a share of the page height. The worst seen is 0.077. */
const DRIFT = 0.1;

/** The rows of the page to look in for the words a model placed at `region`, as fractions from the top. */
export const rowsAround = ({ top, bottom }: Region) => ({
  top: Math.max(0, top - DRIFT),
  bottom: Math.min(1, bottom + DRIFT),
});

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
      className="picture-strip"
      style={{ maxWidth: `min(${size.width}px, ${80 * aspect}vh)` }}
    >
      <div role="img" aria-label={alt} style={{ aspectRatio: String(aspect) }}>
        <img
          src={url}
          alt=""
          style={{ height: percent(1 / down), top: percent(-top / down) }}
        />
      </div>
    </div>
  );
}
