import { useRef } from "react";
import { useLocation } from "react-router-dom";
import { ConversionReview } from "../ConversionReview";
import { useInside } from "./address";
import { DevPage } from "./mode";
import { useRecipe } from "./Recipe";
import { ToolPage } from "./ToolPage";

/** What the menu of a recipe adds to this address to open the prompt exchange. */
export type ConvertState = { prompt?: boolean } | null;

export function ConvertRecipe() {
  const { leave } = useInside();
  const { recipe, show, reload } = useRecipe();
  const state = useLocation().state as ConvertState;
  const title = useRef<HTMLHeadingElement>(null);
  const address = "/recipes/" + recipe.id;
  return (
    <DevPage title="Convert a recipe">
      <ToolPage title="Convert a recipe" titleRef={title}>
        <ConversionReview
          key={recipe.id}
          recipe={recipe}
          prompt={state?.prompt}
          titleRef={title}
          onClose={() => {
            // Someone may have saved the recipe meanwhile.
            void reload();
            leave(address);
          }}
          onApproved={(saved) => {
            show(saved);
            leave(address);
          }}
        />
      </ToolPage>
    </DevPage>
  );
}
