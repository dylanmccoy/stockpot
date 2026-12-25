import { useState } from "react";
import type { Region } from "../pageReading";
import { Button } from "../parts/Button";
import { usePictureUrl } from "./usePictureUrl";

const percent = (value: number) => value * 100 + "%";

/** The whole image in a box of its own, to enlarge and turn. Neither changes the image. */
export function WholeImage({
  image,
  alt,
  marks = [],
  onError,
}: {
  image: Blob;
  alt: string;
  /** Places on it that get a numbered box. */
  marks?: Region[];
  onError?: () => void;
}) {
  const url = usePictureUrl(image);
  const [large, setLarge] = useState(false);
  const [turns, setTurns] = useState(0);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const { width, height } = size;
  const across = turns % 2 === 1;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setLarge(!large)}>
          {large ? "Fit" : "Enlarge"}
        </Button>
        <Button onClick={() => setTurns((turns + 1) % 4)}>Turn</Button>
      </div>
      <div
        role="region"
        aria-label={alt}
        tabIndex={0}
        className="max-h-[45dvh] overflow-auto rounded-lg border border-line bg-soft md:max-h-[70dvh]"
      >
        {url && (
          <div
            className="relative mx-auto"
            style={{
              // As wide as it is, unless there is less room.
              width: large
                ? Math.max(across ? height : width, 1000)
                : `min(100%, ${across ? height : width}px)`,
              aspectRatio: across ? height / width : width / height,
            }}
          >
            <div
              className="absolute top-1/2 left-1/2"
              style={{
                width: across ? percent(width / height) : "100%",
                height: across ? percent(height / width) : "100%",
                transform: `translate(-50%, -50%) rotate(${turns * 90}deg)`,
              }}
            >
              <img
                src={url}
                alt={alt}
                className="size-full"
                onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
                  setSize({
                    width: naturalWidth || 1,
                    height: naturalHeight || 1,
                  })
                }
                onError={onError}
              />
              {marks.map(({ left, right, top, bottom }, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  data-mark={i + 1}
                  className="absolute border-2 border-focus"
                  style={{
                    left: percent(left),
                    top: percent(top),
                    width: percent(right - left),
                    height: percent(bottom - top),
                  }}
                >
                  {/* Above the box, so that it covers no words in it. */}
                  <b className="absolute bottom-full -left-0.5 bg-focus px-1 text-xs text-page">
                    {i + 1}
                  </b>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
