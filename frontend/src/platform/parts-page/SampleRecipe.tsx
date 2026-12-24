import { useState } from "react";
import { DishDrawing } from "../dish/DishDrawing";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Menu, MenuItem } from "../parts/Menu";
import { TabList, TabPanel, Tabs } from "../parts/Tabs";
import { say } from "../parts/Toast";
import { SampleFrame } from "./SampleFrame";
import { CURRY } from "./dishes";

const INGREDIENTS: Array<[amount: string, food: string, missing?: true]> = [
  ["2 cans", "chickpeas, drained"],
  ["1", "yellow onion, diced"],
  ["3 cloves", "garlic, minced"],
  ["1½ tsp", "ground cumin"],
  ["⅓ cup", "heavy cream", true],
  ["", "Cilantro, to finish", true],
];

const Amount = ({ children }: { children: string }) => (
  <b className="font-bold text-accent">{children}</b>
);

const Timer = ({ minutes }: { minutes: number }) => (
  <Button look="inline" onClick={() => say(`Timer set for ${minutes} minutes`)}>
    {minutes} minutes
  </Button>
);

const STEPS = [
  <>
    Cook the <Amount>1</Amount> onion in oil until soft, about{" "}
    <Timer minutes={8} />.
  </>,
  <>
    Stir in <Amount>3 cloves</Amount> garlic and <Amount>1½ tsp</Amount> cumin.
  </>,
  <>
    Add <Amount>2 cans</Amount> chickpeas and simmer for <Timer minutes={10} />.
  </>,
  <>
    Stir in <Amount>⅓ cup</Amount> cream and finish with cilantro.
  </>,
];

/** With a drawing, the usual case, or with a photo that fills its place. */
export function SampleRecipe({ photo }: { photo?: string }) {
  const [servings, setServings] = useState(4);
  const [added, setAdded] = useState(false);
  return (
    <SampleFrame>
      <Tabs defaultValue="recipe">
        <Band
          title="Weeknight chickpea curry"
          picture={
            photo ? (
              <img src={photo} alt="" className="h-full w-full object-cover" />
            ) : (
              <DishDrawing
                words={CURRY}
                className="ml-auto w-72 max-w-none md:w-full"
              />
            )
          }
        >
          <div className="flex flex-wrap items-center gap-3">
            <Button look="main">Cook</Button>
            <span className="flex items-center gap-1">
              <Button
                look="bare"
                icon
                aria-label="Fewer servings"
                disabled={servings === 1}
                onClick={() => setServings(servings - 1)}
              >
                −
              </Button>
              <span role="status">
                <b className="font-bold">{servings}</b> servings
              </span>
              <Button
                look="bare"
                icon
                aria-label="More servings"
                onClick={() => setServings(servings + 1)}
              >
                +
              </Button>
            </span>
            <Menu
              trigger={
                <Button look="bare" icon aria-label="More">
                  …
                </Button>
              }
            >
              <MenuItem>Edit</MenuItem>
              <MenuItem>Print</MenuItem>
              <MenuItem onClick={() => say("Recipe archived", () => {})}>
                Archive
              </MenuItem>
            </Menu>
          </div>
          <TabList
            label="View"
            tabs={[
              { value: "recipe", name: "Recipe" },
              { value: "diagram", name: "Diagram" },
            ]}
          />
        </Band>
        <div className="mx-auto grid max-w-page gap-6 px-4 py-5 md:px-6">
          {!added && (
            <Card
              tone="notice"
              className="flex flex-wrap items-center gap-3 px-4 py-3"
            >
              <div className="flex-1">
                <p className="font-bold">Missing heavy cream and cilantro</p>
                <p className="text-sm text-quiet">You have the other 4</p>
              </div>
              <Button
                look="main"
                className="max-md:w-full"
                onClick={() => {
                  setAdded(true);
                  say("Added 2 to Shopping", () => setAdded(false));
                }}
              >
                Add to Shopping
              </Button>
            </Card>
          )}
          <TabPanel value="recipe">
            <div className="grid gap-6 md:grid-cols-12 md:gap-12">
              <section className="md:col-span-5">
                <h2 className="pb-2 text-xl font-bold">Ingredients</h2>
                <ul>
                  {INGREDIENTS.map(([amount, food, missing]) => (
                    <li
                      key={food}
                      className="flex flex-wrap items-center gap-x-3 py-2"
                    >
                      {amount && <Amount>{amount}</Amount>}
                      <span>{food}</span>
                      {missing && (
                        <span className="rounded-round bg-notice px-3 py-1 text-xs leading-snug font-semibold">
                          Missing
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
              <section className="md:col-span-7">
                <h2 className="pb-2 text-xl font-bold">Steps</h2>
                <ol className="grid gap-3 text-lg">
                  {STEPS.map((step, index) => (
                    <li key={index} className="flex gap-3">
                      <span
                        aria-hidden="true"
                        className="grid size-8 flex-none place-items-center rounded-round bg-band text-base font-bold"
                      >
                        {index + 1}
                      </span>
                      <p>{step}</p>
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          </TabPanel>
          <TabPanel value="diagram">
            <p className="text-quiet">The diagram comes with a later ticket.</p>
          </TabPanel>
        </div>
      </Tabs>
    </SampleFrame>
  );
}
