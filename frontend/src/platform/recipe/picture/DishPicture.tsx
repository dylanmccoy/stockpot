import { useEffect, useState } from "react";
import type { Reply } from "../../api";
import { DishDrawing } from "../../dish/DishDrawing";
import type { DishWords } from "../../dish/words";
import { usePictureUrl } from "../../images/usePictureUrl";
import { usePanelRequest } from "../../usePanelRequest";

/** What a recipe keeps: a photo, a drawing that someone picked, or neither. */
export type Picture = Reply<"RecipePicture">;
export const pictureOf = (recipeId: string) =>
  `/recipes/${encodeURIComponent(recipeId)}/picture`;

/**
 * The photo of a recipe, whole, or its drawing. Neither says more than the title, so both are
 * silent. While a photo loads, and for one that does not come, the drawing stands in its place, and
 * never an earlier photo.
 */
export function DishPicture({
  recipeId,
  picture,
  drawing,
  wide = false,
}: {
  recipeId: string;
  picture: Picture;
  /** The one to draw. Without words it is an empty plate. */
  drawing: DishWords | null;
  /** A drawing stands in the room of a photo too. */
  wide?: boolean;
}) {
  const { kind, version } = picture;
  const { picture: read } = usePanelRequest();
  const [photo, setPhoto] = useState<{ version: number; image: Blob } | null>(
    null,
  );
  useEffect(() => {
    if (kind !== "photo") return;
    let current = true;
    read(pictureOf(recipeId) + "/photo").then(
      (image) => current && setPhoto(image && { version, image }),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [read, recipeId, kind, version]);
  const url = usePictureUrl(
    kind === "photo" && photo?.version === version ? photo.image : null,
  );
  if (kind !== "photo" && !wide)
    return <DishDrawing words={drawing} className="w-full max-w-none" />;
  return (
    <div className="aspect-16/9 w-full">
      {url ? (
        <img src={url} alt="" className="size-full object-contain" />
      ) : (
        <DishDrawing words={drawing} className="mx-auto block h-full w-auto" />
      )}
    </div>
  );
}
