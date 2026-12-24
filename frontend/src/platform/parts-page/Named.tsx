import { DishDrawing } from "../dish/DishDrawing";
import { Band } from "../parts/Band";
import { SampleFrame } from "./SampleFrame";

/** The dishes named in the address, as in `&dish=soup+red+cream+herbs`: type, color, ingredients. */
export function Named() {
  const dishes = new URLSearchParams(location.search).getAll("dish");
  return (
    <SampleFrame>
      <Band title="Dishes in the address" />
      <div className="mx-auto grid max-w-page grid-cols-2 gap-3 px-4 py-5 md:grid-cols-4">
        {dishes.map((dish, i) => {
          const [dish_type, color, ...ingredients] = dish.split(" ");
          return (
            <DishDrawing
              key={i}
              words={{ dish_type, color, ingredients }}
              className="w-full"
            />
          );
        })}
      </div>
    </SampleFrame>
  );
}
