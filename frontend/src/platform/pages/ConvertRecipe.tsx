import { ConversionReview } from "../ConversionReview";
import { useInside } from "./address";
import { DevPage } from "./mode";
import { Old } from "./Old";
import { useRecipe } from "./Recipe";

export function ConvertRecipe() {
  const { leave } = useInside();
  const { recipe, show, reload } = useRecipe();
  const address = "/recipes/" + recipe.id;
  return (
    <DevPage title="Convert a recipe">
      <Old title="Convert a recipe">
        <ConversionReview
          key={recipe.id}
          recipe={recipe}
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
      </Old>
    </DevPage>
  );
}
