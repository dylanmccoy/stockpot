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

/** The saved photo for an `<img>`, once it is here. Never an earlier one in its place. */
export function usePhoto(recipeId: string, { kind, version }: Picture) {
  const { picture } = usePanelRequest();
  const [read, setRead] = useState<{
    version: number;
    image: Blob | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (kind !== "photo") return;
    let current = true;
    setRead(null);
    picture(pictureOf(recipeId) + "/photo").then(
      (image) => current && image && setRead({ version, image }),
      () => current && setRead({ version, image: null }),
    );
    return () => {
      current = false;
    };
  }, [picture, recipeId, kind, version, attempt]);
  const known = kind === "photo" && read?.version === version ? read : null;
  return {
    url: usePictureUrl(known?.image ?? null),
    failed: !!known && !known.image,
    retry: () => setAttempt((n) => n + 1),
  };
}

/**
 * The photo of a recipe, whole, or its drawing. Neither says more than the title, so both are
 * silent. While a photo loads, and for one that does not come, the drawing stands in its place.
 */
export function DishPicture({
  recipeId,
  picture,
  drawing,
  wide = false,
}: {
  recipeId: string;
  picture: Picture;
  /** The one to draw. Null is an empty plate. Undefined is not known yet, and leaves room. */
  drawing: DishWords | null | undefined;
  /** A drawing stands in the room of a photo too. */
  wide?: boolean;
}) {
  const { url } = usePhoto(recipeId, picture);
  if (picture.kind !== "photo" && !wide)
    return drawing === undefined ? (
      <span />
    ) : (
      <DishDrawing words={drawing} className="w-full max-w-none" />
    );
  return (
    <div className="aspect-16/9 w-full">
      {url ? (
        <img src={url} alt="" className="size-full object-contain" />
      ) : (
        drawing !== undefined && (
          <DishDrawing
            words={drawing}
            className="mx-auto block h-full w-auto"
          />
        )
      )}
    </div>
  );
}
