import { useEffect, useState } from "react";
import { Button } from "../parts/Button";
import { usePanelRequest } from "../usePanelRequest";
import { pathOf, whereFrom, type ImageSource } from "./image";

/** Where a saved recipe came from, beside the recipe itself. */
export function ImageOrigin({
  id,
  onOpen,
}: {
  id: string;
  onOpen: () => void;
}) {
  const { read } = usePanelRequest();
  const [source, setSource] = useState<ImageSource | null>(null);
  useEffect(() => {
    let active = true;
    read<ImageSource>(pathOf(id))
      .then((value) => {
        if (active) setSource(value);
      })
      .catch(() => undefined); // The recipe reads the same without it.
    return () => {
      active = false;
    };
  }, [id, read]);
  const from = source && whereFrom(source);
  return (
    <section
      aria-label="Image source"
      className="grid justify-items-start gap-3"
    >
      <p>
        {from ? "Attribution · " + from : "This recipe came from an image."}
      </p>
      <Button onClick={onOpen}>View source image</Button>
    </section>
  );
}
