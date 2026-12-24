import { useState } from "react";
import { Band } from "../parts/Band";
import { Card, CardLink, type Tone } from "../parts/Card";
import { Chip, Chips } from "../parts/Chip";
import { Input } from "../parts/Field";
import cake from "./pictures/cake.svg";
import curry from "./pictures/curry.svg";
import pancakes from "./pictures/pancakes.svg";
import pasta from "./pictures/pasta.svg";
import rice from "./pictures/rice.svg";
import risotto from "./pictures/risotto.svg";
import salad from "./pictures/salad.svg";
import soup from "./pictures/soup.svg";
import { SampleFrame } from "./SampleFrame";

type Sample = [
  title: string,
  picture: string,
  tone: Tone,
  minutes: number,
  missing?: string,
];
const RECIPES: Sample[] = [
  ["Chickpea curry", curry, "peach", 40],
  ["Lemon noodles", pasta, "yellow", 20, "Missing lemons and parmesan"],
  ["Tomato soup", soup, "rose", 50, "Missing cream"],
  ["Bilberry pancakes", pancakes, "blue", 25],
  ["Chopped salad", salad, "green", 15, "Missing 6 of 8"],
  ["Mushroom rice", risotto, "sand", 40, "Missing 9 of 11"],
  ["Cocoa cake", cake, "pink", 70, "Missing raspberries"],
  ["Egg and pea rice", rice, "amber", 15],
];
const CHIPS: Array<[string, (recipe: Sample) => boolean]> = [
  ["All", () => true],
  ["Can make now", (recipe) => !recipe[4]],
  ["30 min or less", (recipe) => recipe[3] <= 30],
];

export function SampleList() {
  const [chosen, setChosen] = useState("All");
  const shown = CHIPS.find(([name]) => name === chosen)?.[1] ?? (() => true);
  return (
    <SampleFrame>
      <Band title="Recipes">
        <Input
          label="Search, or paste a recipe link"
          hideLabel
          type="search"
          placeholder="Search, or paste a recipe link"
          className="w-full md:max-w-dialog md:justify-self-end"
        />
      </Band>
      <div className="mx-auto grid max-w-page gap-4 px-4 py-5 md:px-6">
        <Chips label="Show">
          {CHIPS.map(([name, fits]) => (
            <Chip
              key={name}
              chosen={chosen === name}
              onClick={() => setChosen(name)}
            >
              {name} {RECIPES.filter(fits).length}
            </Chip>
          ))}
        </Chips>
        <ul className="grid grid-cols-2 gap-3 md:gap-5 lg:grid-cols-4">
          {RECIPES.filter(shown).map(
            ([title, picture, tone, minutes, missing]) => (
              <li key={title} className="grid">
                <Card opens tone={tone}>
                  <div className="h-28 overflow-hidden md:h-40">
                    <img
                      src={picture}
                      alt=""
                      className="ml-[16%] w-full max-w-none"
                    />
                  </div>
                  <div className="grid gap-1 p-3">
                    <h2 className="text-lg leading-snug">
                      <CardLink href="?page=recipe">{title}</CardLink>
                    </h2>
                    <p className="text-sm">{minutes} min</p>
                    <p
                      className={
                        "text-sm font-semibold " + (missing ? "" : "text-good")
                      }
                    >
                      {missing ?? "You have everything"}
                    </p>
                  </div>
                </Card>
              </li>
            ),
          )}
        </ul>
      </div>
    </SampleFrame>
  );
}
