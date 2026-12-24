import { box, NONE, oval, ovals, type Shape } from "./shapes";

/** How many lie on a dish: small ones more than large ones. */
export const SMALL = 9;
export const MIDDLE = 7;
export const LARGE = 6;

export type Ingredient = { many: number; shapes: readonly Shape[] };

/** A bite of meat or fish. */
const chunk = (fill: string, line: string, light: string): Shape[] => [
  [
    "M-22-4Q-20-17-8-17L10-16Q23-15 23-3L21 8Q19 17 8 17L-10 16Q-23 15-22-4Z",
    fill,
    line,
    3,
  ],
  ["M-11-6Q-5-9 2-7", NONE, light, 4],
];
const cube = (side: number, fill: string, line?: string): Shape[] => [
  [
    box(-side / 2, -side / 2, side, side, 4.5),
    fill,
    line,
    line ? 3 : undefined,
  ],
];
const slice = (
  r: number,
  rim: string,
  flesh: string,
  more: Shape[] = [],
): Shape[] => [[oval(0, 0, r), rim], [oval(0, 0, r - 4), flesh], ...more];
/** A round slice of citrus fruit. */
const citrus = (rind: string, flesh: string) =>
  slice(18, rind, flesh, [
    ["M0-12V12M-10.5-6L10.5 6M-10.5 6L10.5-6", NONE, rind, 3],
  ]);
/** A wedge of fruit with its skin along the back. */
const wedge = (flesh: string, skin: string): Shape[] => [
  ["M-19-3Q-14 13 1 13T19-4Q0-15-19-3Z", flesh],
  ["M-19-3Q-14 13 1 13T19-4", NONE, skin, 3.5],
];
const strip = (color: string, light: string): Shape[] => [
  ["M-15 5Q0-10 15 3", NONE, color, 10],
  ["M-11 0Q-4-6 3-5", NONE, light, 3],
];
const HEAD = ovals(
  [
    [-9, 0],
    [9, 0],
    [0, -8],
  ],
  8.5,
);
const floret = (fill: string, line: string, stalk: string): Shape[] => [
  ["M-4 2L-3 15H4L5 2Z", stalk, line, 2],
  [HEAD, line, line, 4],
  [HEAD, fill],
  ["M-10-1q3-4 6-2M1-9q3-4 6-2", NONE, line, 2],
];

/**
 * One piece of each ingredient around 0,0, as it lies in finished food: a cube, a slice, a leaf.
 * 14 to 46 across, on a dish of 300. Few marks, because it is small. Where two look alike, their
 * color tells them apart.
 */
const ingredients: Record<string, [many: number, shapes: Shape[]]> = {
  // Meat, fish and protein
  beef: [LARGE, chunk("beef", "beef-dark", "beef-light")],
  pork: [LARGE, chunk("pork", "pork-dark", "cream")],
  chicken: [LARGE, chunk("golden", "golden-dark", "golden-light")],
  bacon: [
    MIDDLE,
    [
      ["M-17 0Q-9-12 0 0T17 0", NONE, "meat", 12],
      ["M-17-1Q-9-13 0-1T17-1", NONE, "pork", 3.5],
    ],
  ],
  sausage: [
    MIDDLE,
    [
      [oval(0, 0, 14), "sausage", "beef-dark", 3],
      [
        ovals(
          [
            [-5, -3],
            [4, -5],
            [5, 4],
            [-3, 5],
          ],
          1.7,
        ),
        "pork",
      ],
    ],
  ],
  fish: [
    LARGE,
    [
      [
        "M-22 5Q-20-14 0-15 22-14 22 2 20 14 0 15-19 16-22 5Z",
        "cream",
        "cream-dark",
        3,
      ],
      ["M-9-8Q-4 0-9 9M3-9Q8 0 3 9", NONE, "cream-dark", 2.5],
    ],
  ],
  salmon: [
    LARGE,
    [
      [
        "M-22 5Q-20-14 0-15 22-14 22 2 20 14 0 15-19 16-22 5Z",
        "salmon",
        "salmon-dark",
        3,
      ],
      ["M-9-8Q-4 0-9 9M3-9Q8 0 3 9", NONE, "salmon-light", 3],
    ],
  ],
  shrimp: [
    MIDDLE,
    [
      ["M-9 11Q13 14 12-3 9-14-7-11", NONE, "salmon-dark", 13],
      ["M-9 11Q13 14 12-3 9-14-7-11", NONE, "shrimp", 8],
      ["M-10 11L-20 6-18 17Z", "salmon-dark"],
    ],
  ],
  shellfish: [
    MIDDLE,
    [
      [
        "M-20 2Q-12-15 6-13 21-9 20 3 12 14-4 13-17 11-20 2Z",
        "shell",
        "shell-dark",
        3,
      ],
      ["M-11 2Q-3-7 7-5 14-2 12 3 4 9-4 7-10 6-11 2Z", "salmon-light"],
    ],
  ],
  tofu: [MIDDLE, cube(27, "cream", "wood")],
  egg: [
    LARGE,
    [
      ["M-19 5C-22-11-6-18 7-14 21-9 20 9 8 14-3 18-16 16-19 5Z", "cream"],
      [oval(0, 0, 8), "yolk"],
    ],
  ],

  // Vegetables
  tomato: [
    MIDDLE,
    slice(17, "red", "red-light", [["M0-9V9M-9 0H9", NONE, "salmon-light", 3]]),
  ],
  onion: [
    MIDDLE,
    [
      [oval(0, 0, 14), NONE, "onion", 4.5],
      [oval(0, 0, 7), NONE, "onion-light", 3],
    ],
  ],
  scallion: [SMALL, [[oval(0, 0, 7), "green-pale", "leaf-light", 4]]],
  garlic: [
    SMALL,
    [["M-9 1Q-7-8 2-8 12-6 9 3 5 9-2 7-9 7-9 1Z", "cream", "cream-dark", 2.5]],
  ],
  carrot: [SMALL, cube(18, "orange")],
  potato: [MIDDLE, cube(26, "potato", "wood-dark")],
  sweet_potato: [MIDDLE, cube(25, "orange-light", "orange-dark")],
  squash: [MIDDLE, wedge("orange", "orange-dark")],
  beet: [
    MIDDLE,
    slice(15, "beet", "magenta", [[oval(0, 0, 5), NONE, "beet", 2.5]]),
  ],
  bell_pepper: [MIDDLE, strip("red", "red-light")],
  chili: [SMALL, [[oval(0, 0, 7), "yellow-light", "red", 4.5]]],
  cucumber: [
    MIDDLE,
    slice(17, "leaf", "green-pale", [
      [
        ovals(
          [
            [-4, -4],
            [5, -3],
            [0, 5],
          ],
          2,
        ),
        "leaf-light",
      ],
    ]),
  ],
  zucchini: [
    MIDDLE,
    slice(16, "leaf", "avocado", [
      [
        ovals(
          [
            [-4, -4],
            [5, -3],
            [0, 5],
          ],
          1.6,
        ),
        "cream",
      ],
    ]),
  ],
  eggplant: [
    MIDDLE,
    slice(16, "purple", "golden-light", [
      [
        ovals(
          [
            [-4, -4],
            [5, -3],
            [0, 5],
          ],
          1.6,
        ),
        "wood",
      ],
    ]),
  ],
  broccoli: [MIDDLE, floret("leaf", "leaf-dark", "leaf-light")],
  cauliflower: [MIDDLE, floret("cream", "cream-dark", "cream")],
  cabbage: [
    MIDDLE,
    [
      ["M-17-5Q-8-14 0-6T17-7M-16 6Q-7-3 1 5T16 4", NONE, "leaf-light", 6],
      ["M-17-5Q-8-14 0-6T17-7M-16 6Q-7-3 1 5T16 4", NONE, "green-pale", 2.5],
    ],
  ],
  leafy_greens: [
    MIDDLE,
    [
      [
        "M-19 2Q-19-9-9-9-5-17 4-12 15-14 16-4 23 3 14 8 9 16 0 12-10 16-13 9-19 8-19 2Z",
        "leaf",
      ],
      ["M-13 2Q0-2 13-1", NONE, "leaf-light", 2.5],
    ],
  ],
  asparagus: [
    MIDDLE,
    [
      ["M-19 6L8-2", NONE, "leaf-light", 8],
      ["M6-7Q18-11 22-6 19 1 9 3Z", "leaf"],
    ],
  ],
  celery: [
    SMALL,
    [
      ["M-9 5Q0-9 9 5", NONE, "leaf-light", 8],
      ["M-9 4Q0-9 9 4", NONE, "green-pale", 3],
    ],
  ],
  radish: [MIDDLE, slice(14, "magenta", "cream")],
  mushroom: [
    LARGE,
    [
      ["M-5 2h11l1 11q-6 4-13 0z", "mushroom-pale", "brown-dark", 3],
      ["M-17 3C-18-18 18-19 17 3Q0 7-17 3Z", "brown", "brown-dark", 3],
    ],
  ],
  corn: [
    SMALL,
    [
      [
        ovals(
          [
            [-6, -4],
            [6, -3],
            [0, 7],
          ],
          5.5,
          5,
        ),
        "yellow",
        "yellow-dark",
        1.5,
      ],
    ],
  ],
  peas: [
    SMALL,
    [
      [oval(0, 0, 7), "pea"],
      [oval(-2, -2, 2), "green-pale"],
    ],
  ],
  green_beans: [MIDDLE, strip("leaf", "leaf-light")],
  beans: [
    SMALL,
    [
      [
        "M-12-1C-12-10 1-11 8-7 15-3 13 7 6 7 1 7 0 2-4 4-9 7-12 4-12-1Z",
        "bean",
      ],
      ["M-7-3Q-4-6 0-5", NONE, "red-light", 2.5],
    ],
  ],
  chickpeas: [
    SMALL,
    [
      [oval(0, 0, 9), "golden-light", "wood-dark", 2.5],
      ["M0-4Q3 0 0 3", NONE, "wood-dark", 2],
    ],
  ],
  lentils: [
    SMALL,
    [
      [
        ovals(
          [
            [-6, -4],
            [6, -3],
            [0, 6],
          ],
          5.5,
          4.5,
        ),
        "olive",
        "olive-dark",
        2,
      ],
    ],
  ],
  avocado: [MIDDLE, wedge("avocado", "leaf")],
  olives: [SMALL, [[oval(0, 0, 7), "green-pale", "purple-dark", 6]]],

  // Grains, dairy and fat
  rice: [
    SMALL,
    [
      ["M-9-5l6-3M3-6l6 3M-7 5l6 2M5 5l5-3", NONE, "cream-dark", 7],
      ["M-9-5l6-3M3-6l6 3M-7 5l6 2M5 5l5-3", NONE, "cream", 4],
    ],
  ],
  pasta: [
    MIDDLE,
    [
      ["M-14 6L12-6", NONE, "yellow-dark", 14],
      ["M-14 6L12-6", NONE, "yellow-light", 9],
      [oval(13, -6, 3), "yellow-dark"],
    ],
  ],
  noodles: [
    MIDDLE,
    [
      [
        "M-18-4q6-9 12 0t12 0 12 0M-18 6q6-9 12 0t12 0 12 0",
        NONE,
        "yellow-dark",
        6.5,
      ],
      [
        "M-18-4q6-9 12 0t12 0 12 0M-18 6q6-9 12 0t12 0 12 0",
        NONE,
        "yellow-light",
        3.5,
      ],
    ],
  ],
  bread: [MIDDLE, cube(22, "crouton", "crouton-dark")],
  cheese: [MIDDLE, cube(22, "cheese", "cheese-dark")],
  cream: [
    LARGE,
    [
      [
        "M-17 3C-19-8-8-15 3-14 15-13 20-3 15 6 10 14-3 14-9 12-14 11-17 8-17 3Z",
        "cream",
        "cream-dark",
        2.5,
      ],
      ["M-9 5C-10-5 2-10 8-4 12 3 3 8 0 2", NONE, "cream-dark", 2.5],
    ],
  ],
  butter: [1, [[box(-16, -14, 32, 28, 5), "butter"]]],

  // Fruit
  apple: [MIDDLE, wedge("cream", "red")],
  banana: [
    MIDDLE,
    slice(14, "yellow", "yellow-light", [
      [
        ovals(
          [
            [-3, -2],
            [3, -2],
            [0, 3],
          ],
          1.4,
        ),
        "yellow-dark",
      ],
    ]),
  ],
  orange: [MIDDLE, citrus("orange", "orange-light")],
  lemon: [MIDDLE, citrus("yellow", "yellow-light")],
  lime: [MIDDLE, citrus("leaf-light", "green-pale")],
  strawberry: [
    MIDDLE,
    [
      [
        "M0 15C-10 9-16 0-12-8-8-13-2-12 0-9 2-12 8-13 12-8 16 0 10 9 0 15Z",
        "red",
      ],
      ["M0 8C-5 4-7-1-5-4-2-7 2-7 5-4 7-1 5 4 0 8Z", "salmon-light"],
    ],
  ],
  blueberry: [
    MIDDLE,
    [
      [oval(0, 0, 10), "blue"],
      [oval(-3, -3, 3), "blue-light"],
    ],
  ],
  raspberry: [
    MIDDLE,
    [
      [oval(0, 0, 11), "magenta"],
      [
        ovals(
          [
            [-4, -3],
            [4, -3],
            [0, 4],
          ],
          2.4,
        ),
        "magenta-light",
      ],
    ],
  ],
  cherry: [
    MIDDLE,
    [
      [oval(0, 0, 11), "cherry"],
      ["M-5-1Q-5-5-1-6", NONE, "red-light", 3],
    ],
  ],
  peach: [MIDDLE, wedge("orange-light", "salmon-dark")],
  pear: [MIDDLE, wedge("yellow-light", "olive")],
  pineapple: [
    MIDDLE,
    [
      ["M-9-12H9L16 11Q0 17-16 11Z", "yellow", "yellow-dark", 3],
      ["M-3-5L-5 6M4-5L6 6", NONE, "yellow-dark", 2.5],
    ],
  ],
  mango: [MIDDLE, cube(23, "mango", "orange")],
  grapes: [
    MIDDLE,
    [
      [oval(0, 0, 11), "purple"],
      [oval(-3, -4, 4, 3), "purple-light"],
    ],
  ],
  coconut: [
    SMALL,
    [
      ["M-12 4Q0-9 12 4", NONE, "brown", 8],
      ["M-12 5Q0-8 12 5", NONE, "cream", 5.5],
    ],
  ],
  raisins: [
    SMALL,
    [
      ["M-9 0Q-7-7 1-6 9-5 8 1 6 7-1 6-9 6-9 0Z", "raisin"],
      ["M-4-1Q0-3 4 0", NONE, "purple-light", 2],
    ],
  ],

  // Herbs, seeds and sweets
  herbs: [
    MIDDLE,
    [
      ["M-14 0Q0-15 14 0 0 15-14 0Z", "leaf"],
      ["M-9 0H8", NONE, "leaf-dark", 2],
    ],
  ],
  seeds: [
    SMALL,
    [
      ["M-10-7l4 2M5-9l4 3M-3 1l1 5M8 5l4-2", NONE, "wood-dark", 7],
      ["M-10-7l4 2M5-9l4 3M-3 1l1 5M8 5l4-2", NONE, "seed", 4],
    ],
  ],
  nuts: [
    SMALL,
    [
      [
        "M-12 1Q-6-9 5-8 13-5 12 2 6 9-4 8-11 7-12 1Z",
        "wood",
        "wood-dark",
        2.5,
      ],
      ["M-6 1Q0-3 7-1", NONE, "wood-dark", 2],
    ],
  ],
  chocolate: [
    SMALL,
    [
      ["M0-9Q9-1 8 5 0 11-8 5-9-1 0-9Z", "cocoa", "cocoa-light", 2],
      ["M-3 2Q-3-2-1-4", NONE, "brown", 2.5],
    ],
  ],
  syrup: [
    1,
    [
      [
        "M-36 4C-42-18-16-30 2-26 20-34 40-18 36 2 42 20 22 32 8 24-8 34-32 24-36 4Z",
        "syrup",
      ],
      ["M-22-4Q-18-15-4-16", NONE, "golden-light", 4],
    ],
  ],
};

/** A map, because a word comes from outside and an object also has `constructor`. */
export const PIECES = new Map(
  Object.entries(ingredients).map(([word, [many, shapes]]) => [
    word,
    { many, shapes } as Ingredient,
  ]),
);
