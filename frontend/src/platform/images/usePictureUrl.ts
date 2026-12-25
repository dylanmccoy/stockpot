import { useEffect, useState } from "react";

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
