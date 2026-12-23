import { useEffect, useState } from "react";
import "./StoredPicture.css";

/** A box on the picture, as fractions of its width and height. */
export type Region = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

/** A URL for a blob that does not outlive the component. */
function usePictureUrl(image: Blob | null) {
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

/** Only this part of the picture, at its own size or smaller. */
export function PictureRegion({
  image,
  size,
  region,
  alt,
}: {
  image: Blob;
  size: { width: number; height: number };
  region: Region;
  alt: string;
}) {
  const url = usePictureUrl(image);
  if (!url) return null;
  const across = region.right - region.left;
  const down = region.bottom - region.top;
  const aspect = (across * size.width) / (down * size.height);
  return (
    <div
      role="img"
      aria-label={alt}
      className="picture-region"
      style={{
        aspectRatio: String(aspect),
        width: `min(100%, ${across * size.width}px, ${40 * aspect}vh)`,
      }}
    >
      <img
        src={url}
        alt=""
        style={{
          width: percent(1 / across),
          height: percent(1 / down),
          left: percent(-region.left / across),
          top: percent(-region.top / down),
        }}
      />
    </div>
  );
}
