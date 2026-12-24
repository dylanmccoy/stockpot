import { box, NONE, oval, ovals, type Shape } from "./shapes";

/** A slice of citrus fruit: rind, pith and segments. */
const slice = (rind: string, flesh: string): Shape[] => [
  [oval(0, 0, 22), rind],
  [oval(0, 0, 18), "cream"],
  [
    "M0-3L-6-14Q0-18 6-14ZM0 3L-6 14Q0 18 6 14ZM3-1.5L15-9Q18-4 16 2ZM3 2L16 5Q15 11 9 14ZM-3-1.5L-15-9Q-18-4-16 2ZM-3 2L-16 5Q-15 11-9 14Z",
    flesh,
  ],
];

const NOODLE =
  "M-24-10q8-10 16 0t16 0 16 0M-24 1q8-10 16 0t16 0 16 0M-24 12q8-10 16 0t16 0 16 0";

const CAULIFLOWER = ovals(
  [
    [-12, -1],
    [12, -1],
    [-7, -11],
    [7, -11],
    [0, 1],
  ],
  10,
);

/**
 * Each ingredient alone, around 0,0 and at most 26 to each side. A bright outline and one or two
 * marks have to be enough, because a piece is 25 to 40 px wide on a card.
 */
const pieces: Record<string, readonly Shape[]> = {
  // Meat, fish and protein
  beef: [
    [
      "M-22 4C-28-14-6-24 10-19 26-15 28 2 18 10 10 16 4 10-2 16-10 24-19 16-22 4Z",
      "meat",
      "pink-light",
      5,
    ],
    ["M2-15Q-2-5-12 2M-2-5Q6-4 10 3", NONE, "cream", 5],
    ["M12-8l6 5M-12 9l5 3", NONE, "meat-light", 3],
  ],
  pork: [
    [
      "M-23 2C-26-14-10-22 6-20 22-17 27-3 21 8 14 20-4 21-14 16-20 13-22 8-23 2Z",
      "pink",
      "pink-light",
      6,
    ],
    [oval(-2, -2, 6), "cream", "meat-light", 3],
    ["M-15 3Q-14-9-4-13M8 11Q16 6 15-4M-9 11l5 1", NONE, "meat-light", 3],
  ],
  chicken: [
    ["M4 5L18 18", NONE, "cream-dark", 11],
    [
      ovals(
        [
          [22, 16],
          [17, 22],
        ],
        5,
      ),
      "cream",
      "cream-dark",
      2,
    ],
    ["M4 5L18 18", NONE, "cream", 7],
    [
      "M-22-6C-24-20-8-26 4-18 14-11 14 2 8 8 2 13-6 13-12 9-19 5-21 1-22-6Z",
      "golden",
      "golden-dark",
      3,
    ],
    ["M-14-9Q-10-16-2-14", NONE, "golden-light", 4],
  ],
  bacon: [
    ["M-24-8q8-14 16 0t16 0 16 0v17q-8-14-16 0t-16 0-16 0z", "meat"],
    ["M-24-2q8-14 16 0t16 0 16 0", NONE, "pink-light", 5],
    ["M-24 5q8-14 16 0t16 0 16 0", NONE, "pink-light", 2],
  ],
  sausage: [
    ["M-17-8Q-6 14 17 5", NONE, "brown-dark", 20],
    ["M-17-8Q-6 14 17 5", NONE, "sausage", 15],
    ["M-8-5l-5 6M2 1l-3 7M12 1l0 8", NONE, "brown-dark", 2.5],
  ],
  fish: [
    ["M12 0L26-13Q21 0 26 13Z", "fish-dark"],
    ["M-26 1Q-6-22 16 0-6 22-26 1Z", "fish", "fish-dark", 2],
    ["M-10-9Q-5 0-10 10M0-6q3 6 0 12M7-4q2 4 0 8", NONE, "fish-dark", 2],
    [oval(-17, -2, 2.5), "pan"],
  ],
  salmon: [
    ["M-24 8Q-22-14 2-16 22-17 24-6 25 6 12 9-6 12-24 8Z", "salmon"],
    ["M-24 8Q-6 12 12 9 25 6 24-6L25 1Q26 13 12 15-6 18-24 14Z", "fish-dark"],
    ["M-13-6Q-7 0-10 7M-4-11Q4-2 0 7M7-12Q14-4 10 6", NONE, "pink-light", 3.5],
  ],
  shrimp: [
    ["M-14 15L-25 11-23 23Z", "orange-dark"],
    ["M-14 15Q14 20 14-2 13-15-4-14", NONE, "orange-dark", 17],
    ["M-14 15Q14 20 14-2 13-15-4-14", NONE, "shrimp", 13],
    ["M-3 10l-1 12M7 6l7 9M7-3l13 0M4-8l6-10", NONE, "orange-dark", 2.5],
    [oval(-6, -16, 2.2), "pan"],
    ["M-10-15Q-22-20-24-10M-10-12Q-18-12-19-4", NONE, "orange-dark", 2],
  ],
  shellfish: [
    ["M-8 14h16l3 9h-22z", "pink-dark"],
    [
      "M0 18C-12 16-27 4-24-7-22-12-18-10-17-14-14-20-9-16-7-20-3-24 3-24 7-20 9-16 14-20 17-14 18-10 22-12 24-7 27 4 12 16 0 18Z",
      "pink-light",
      "pink-dark",
      2.5,
    ],
    [
      "M0 15V-15M-4 14L-14-10M4 14L14-10M-8 12L-20-3M8 12L20-3",
      NONE,
      "pink-dark",
      2.5,
    ],
  ],
  tofu: [
    ["M-22-9L2-19 22-10V9L-2 21-22 11Z", "cream-dark"],
    ["M-22-9L2-19 22-10-2 1Z", "cream"],
    ["M-22-9L-2 1V21L-22 11Z", "tofu"],
    ["M-15 0v6M-8 4v6", NONE, "golden", 2.5],
  ],
  egg: [
    [
      "M-22 3C-24-14-6-22 7-19 24-14 25 9 11 17-3 23-20 18-22 3Z",
      "cream",
      "cream-dark",
      1.5,
    ],
    [oval(1, 0, 10), "yolk"],
    ["M-4-3Q-2-6 2-6", NONE, "yellow-light", 3],
  ],

  // Vegetables
  tomato: [
    [oval(0, 0, 21), "red"],
    [oval(0, 0, 16), "red-light"],
    ["M0-15V15M-13-7.5L13 7.5M-13 7.5L13-7.5", NONE, "red", 4],
    [
      ovals(
        [
          [-6, -10],
          [6, -10],
          [-12, 0],
          [12, 0],
          [-6, 10],
          [6, 10],
        ],
        1.8,
        2.4,
      ),
      "yellow-light",
    ],
  ],
  onion: [
    ["M-4 22l-3 4M0 22v4M4 22l3 4", NONE, "brown-dark", 2],
    [
      "M-2-25Q2-27 3-24 4-14 13-10C26-2 24 14 14 20 6 24-6 24-14 20-24 14-26-2-13-10-4-14-3-19-2-25Z",
      "golden",
      "golden-dark",
      2.5,
    ],
    ["M0-13V21M-6-9Q-15 4-8 19M6-9Q15 4 8 19", NONE, "golden-dark", 2],
    ["M-17 1Q-17-3-14-6", NONE, "golden-light", 3.5],
  ],
  scallion: [
    ["M-6 5Q4-4 9-22M-6 5Q8 0 22-14M-6 5Q8 6 24-2", NONE, "leaf", 6],
    ["M-17 15L-4 3", NONE, "leaf-light", 10],
    ["M-18 16L-11 9.5", NONE, "cream", 10],
    ["M-21 17l-5 1M-20 20l-3 4M-17 21v5", NONE, "cream-dark", 2],
  ],
  garlic: [
    [
      "M-2-24Q3-26 4-22 4-14 12-8 24 0 21 11 17 21 0 20-17 21-21 11-24 0-12-8-3-14-2-24Z",
      "cream",
      "garlic",
      2.5,
    ],
    ["M0-13V18M-6-8Q-14 5-8 17M6-8Q14 5 8 17", NONE, "garlic", 2.5],
  ],
  carrot: [
    ["M10-10Q12-20 8-25M11-11Q20-16 19-25M11-9Q20-10 25-15", NONE, "leaf", 4.5],
    [
      "M-23 22C-19 6-9-8 2-14 8-17 17-9 14-2 8 9-6 19-23 22Z",
      "orange",
      "orange-dark",
      1.5,
    ],
    ["M-3-7l6 6M-9 1l5 5M7 2l-4-4M-11 13l-3-4", NONE, "orange-dark", 2.5],
  ],
  potato: [
    [
      "M-23 2C-23-13-8-19 6-17 21-15 27-2 21 8 14 19-5 17-14 15-20 13-23 9-23 2Z",
      "potato",
      "brown",
      2.5,
    ],
    [
      ovals(
        [
          [-11, -3],
          [3, 7],
          [11, -6],
          [-3, -10],
          [-9, 8],
        ],
        2.2,
        1.6,
      ),
      "brown",
    ],
    ["M-15-7Q-9-13-1-13", NONE, "golden-light", 3],
  ],
  sweet_potato: [
    ["M-25 13C-20-6-4-18 12-17 26-15 23 2 11 9-1 16-14 12-25 13Z", "pink-dark"],
    [oval(12, -5, 10, 11), "orange-light"],
    [oval(12, -5, 7.5, 8.5), "orange"],
    ["M-14 6l4-3M-4 9l4-2M-8-3l4-2", NONE, "purple", 2],
  ],
  squash: [
    ["M-2-14Q-3-22 4-25", NONE, "leaf-dark", 6],
    [
      ovals(
        [
          [-13, 3],
          [13, 3],
        ],
        12,
        16,
      ),
      "orange",
      "orange-dark",
      2,
    ],
    [oval(0, 3, 10, 18), "orange", "orange-dark", 2],
    ["M-3-9Q-6 1-4 10M-17-5q-3 6-1 12", NONE, "orange-light", 3],
  ],
  beet: [
    ["M0-7L0-24M-2-7L-11-21M2-7L11-21", NONE, "beet", 3],
    [
      ovals(
        [
          [-11, -21],
          [0, -22],
          [11, -21],
        ],
        5,
        4,
      ),
      "leaf",
    ],
    ["M0 25Q-2 17-8 14C-21 9-19-8 0-8 19-8 21 9 8 14 2 17 0 25Z", "beet"],
    ["M-11 2Q-9-3-4-3", NONE, "magenta-light", 3],
  ],
  bell_pepper: [
    ["M0-11Q-1-19 6-23", NONE, "leaf-dark", 6],
    [
      "M0-12C6-19 24-17 21 0 20 13 14 22 7 20 3 18 3 21 0 21-3 21-3 18-7 20-14 22-20 13-21 0-24-17-6-19 0-12Z",
      "red",
      "red-dark",
      2,
    ],
    ["M-7-8Q-9 5-5 14M7-8Q9 5 5 14", NONE, "red-dark", 2.5],
    ["M-15-6Q-16 2-13 8", NONE, "red-light", 4],
  ],
  chili: [
    ["M-12-13Q-19-15-20-23", NONE, "leaf-dark", 4.5],
    ["M-18-8Q-14-17-5-13C6-7 13 6 25 15 9 20-14 9-18-8Z", "red"],
    ["M-19-7Q-14-3-10-6-9-10-4-12-10-18-16-13Z", "leaf"],
    ["M-8 1Q-2 8 6 11", NONE, "red-light", 3],
  ],
  cucumber: [
    [oval(0, 0, 21), "leaf"],
    [oval(0, 0, 17), "green-pale"],
    [
      ovals(
        [
          [0, -8],
          [7, -4],
          [7, 4],
          [0, 8],
          [-7, 4],
          [-7, -4],
        ],
        2,
        3,
      ),
      "leaf-light",
    ],
  ],
  zucchini: [
    ["M-14-13L16 13", NONE, "leaf-dark", 19],
    ["M-14-13L16 13", NONE, "leaf", 15],
    ["M-15-16L10 6M-8-1L4 9", NONE, "leaf-light", 2],
    [oval(17, 14, 8), "green-pale", "leaf-dark", 2],
    ["M-19-17l-5-5", NONE, "leaf-light", 7],
  ],
  eggplant: [
    [
      "M-9-15C6-19 24-3 21 11 17 26-3 24-11 10-15 2-17-9-9-15Z",
      "purple",
      "purple-dark",
      2,
    ],
    ["M-14-15l-6-8", NONE, "leaf-dark", 5],
    ["M-19-5Q-19-18-5-20L2-13-6-12-6-4-12-8Z", "leaf"],
    ["M7-5Q14 1 14 9", NONE, "purple-light", 4],
  ],
  broccoli: [
    ["M-6 3L-3 23H5L8 3Z", "leaf-light", "leaf-dark", 1.5],
    [
      ovals(
        [
          [-13, -2],
          [13, -2],
          [-7, -12],
          [8, -12],
          [0, -2],
        ],
        10,
      ),
      "leaf",
    ],
    [
      ovals(
        [
          [-13, -4],
          [9, -14],
          [2, -3],
          [-5, -14],
        ],
        3,
      ),
      "leaf-light",
    ],
  ],
  cauliflower: [
    [
      "M-24 2Q-23 22 0 23 23 22 24 2 14 6 0 6-14 6-24 2Z",
      "leaf-light",
      "leaf",
      2,
    ],
    [CAULIFLOWER, "cream", "cream-dark", 4],
    [CAULIFLOWER, "cream"],
    [
      "M-15-3q4-5 8-2M-4-11q4-5 8-2M6-2q4-5 8-2M-4 3q4-4 7-1",
      NONE,
      "cream-dark",
      2,
    ],
    ["M-12 23Q-16 12-22 6M12 23Q16 12 22 6", NONE, "leaf", 2],
  ],
  cabbage: [
    [oval(0, 0, 22), "leaf-light", "leaf", 2.5],
    [
      "M0 21V-14M0 10L-14-2M0 10L14-2M0-1L-9-12M0-1L9-12",
      NONE,
      "green-pale",
      3.5,
    ],
    ["M-21-4Q-12-10-13-19M21-4Q12-10 13-19", NONE, "leaf", 2.5],
  ],
  leafy_greens: [
    [
      "M0 14C-9 18-15 12-13 6-22 5-22-4-16-7-20-14-13-20-8-17-6-25 6-25 8-17 13-20 20-14 16-7 22-4 22 5 13 6 15 12 9 18 0 14Z",
      "leaf",
      "leaf-dark",
      1.5,
    ],
    ["M0 25V-15M0 7L-10 0M0 7L10 0M0-4L-9-10M0-4L9-10", NONE, "green-pale", 3],
  ],
  asparagus: [
    ["M-22 20L9-8", NONE, "leaf-dark", 11],
    ["M-22 20L9-8", NONE, "leaf-light", 7.5],
    ["M4-11Q9-23 23-22 22-9 11-3Z", "leaf-dark"],
    ["M10-10l7-7M-3-3l7 5M-12 6l7 5", NONE, "leaf-dark", 3],
  ],
  celery: [
    ["M-3 24Q-6 4-10-10M1 24V-13M5 24Q8 4 12-10", NONE, "leaf-light", 8],
    ["M-3 23Q-6 6-9-6M1 23V-9M5 23Q8 6 11-6", NONE, "green-pale", 2],
    [
      ovals(
        [
          [-13, -15],
          [1, -19],
          [14, -15],
          [-6, -12],
          [8, -12],
        ],
        6,
      ),
      "leaf",
    ],
  ],
  radish: [
    ["M0-7Q-3-17-10-22M0-7Q3-17 10-22M0-7V-24", NONE, "leaf", 6],
    ["M0 25Q-1 18-7 14C-21 7-18-9 0-9 18-9 21 7 7 14 1 18 0 25Z", "radish"],
    ["M0 25Q-1 18-7 14-3 10 0 10 3 10 7 14 1 18 0 25Z", "cream"],
    ["M-10 1Q-8-4-3-4", NONE, "pink-light", 3.5],
  ],
  mushroom: [
    ["M-8 0h16l2 17q-10 7-20 0z", "mushroom-pale", "brown-dark", 2.5],
    ["M-24 3C-24-27 24-27 24 3Q0 9-24 3Z", "brown", "brown-dark", 2.5],
    ["M-15-6Q-11-15-2-16", NONE, "brown-light", 4],
  ],
  corn: [
    ["M-20 22Q-24 4-10-4L6 14Q-4 25-20 22Z", "leaf"],
    ["M-11 5C-10-10 6-23 18-22 24-14 10 7-4 12Z", "yellow", "yellow-dark", 1.5],
    [
      ovals(
        [
          [-4, 2],
          [3, -5],
          [10, -12],
          [2, 4],
          [9, -3],
          [15, -11],
          [-4, -6],
          [4, -13],
        ],
        2.2,
      ),
      "yellow-light",
    ],
    ["M-20 22Q-12 10-13-2", NONE, "leaf-light", 3],
  ],
  peas: [
    ["M-26-7Q0 26 26-7 12-1 0-1-12-1-26-7Z", "leaf", "leaf-dark", 1.5],
    [
      ovals(
        [
          [-13, -1],
          [-4.5, 3],
          [4.5, 3],
          [13, -1],
        ],
        6,
      ),
      "pea",
    ],
    [
      ovals(
        [
          [-15, -3],
          [-6, 1],
          [3, 1],
          [11, -3],
        ],
        1.8,
      ),
      "green-pale",
    ],
    ["M25-7v-5", NONE, "leaf-dark", 3],
  ],
  green_beans: [
    ["M-23-8Q-2 6 22-12M-22 12Q2 18 23 2", NONE, "leaf-dark", 9],
    ["M-23-8Q-2 6 22-12M-22 12Q2 18 23 2", NONE, "leaf-light", 5.5],
    ["M-12-3h.1M-2-1h.1M9-4h.1M-11 14h.1M0 14h.1M11 10h.1", NONE, "leaf", 4.5],
  ],
  beans: [
    [
      "M-23-6C-22-18-7-20 0-14 6-8 0-3-5-4-10-5-12 0-16 1-21 2-23-1-23-6ZM-1 12C-2-1 11-6 18-2 27 4 22 16 15 14 10 12 8 16 5 19 1 21-1 17-1 12Z",
      "bean",
      "bean-dark",
      2,
    ],
    ["M-18-9Q-14-14-8-13M9 2Q14 0 17 4", NONE, "red-light", 3],
  ],
  chickpeas: [
    [
      ovals(
        [
          [-11, -7],
          [11, -7],
          [0, 11],
        ],
        10.5,
      ),
      "golden-light",
      "wood-dark",
      2,
    ],
    ["M-11-13q3 5 0 9M11-13q3 5 0 9M0 5q3 5 0 9", NONE, "wood-dark", 2.5],
  ],
  lentils: [
    [
      ovals(
        [
          [-13, -9],
          [2, -14],
          [15, -5],
          [-4, 0],
          [-16, 8],
          [9, 9],
          [-3, 15],
        ],
        7.5,
        5.5,
      ),
      "olive",
      "olive-dark",
      2,
    ],
    [
      ovals(
        [
          [-15, -10],
          [0, -15],
          [13, -6],
          [-6, -1],
          [-18, 7],
          [7, 8],
          [-5, 14],
        ],
        2.2,
        1.4,
      ),
      "green-pale",
    ],
  ],
  avocado: [
    [
      "M0-25C9-25 9-12 15-4 24 9 14 24 0 24-14 24-24 9-15-4-9-12-9-25 0-25Z",
      "leaf-dark",
    ],
    [
      "M0-21C6-21 6-10 11-2 19 9 11 20 0 20-11 20-19 9-11-2-6-10-6-21 0-21Z",
      "avocado",
    ],
    [oval(0, 8, 8.5), "brown", "brown-dark", 2],
    ["M-4 5Q-2 2 2 3", NONE, "brown-light", 2.5],
  ],
  olives: [
    [oval(-10, 5, 13, 12), "purple-dark"],
    [oval(12, -6, 12, 11), "olive", "olive-dark", 2],
    [
      ovals(
        [
          [-10, 5],
          [13, -7],
        ],
        4.5,
      ),
      "red-light",
    ],
    ["M-18 1Q-16-3-12-4", NONE, "purple-light", 2.5],
  ],

  // Grains, dairy and fat
  rice: [
    ["M-25 13Q-19-13 0-15 19-13 25 13 0 21-25 13Z", "cream", "cream-dark", 2.5],
    [
      "M-15 5l5-3M-6-6l5 3M4-9l5 2M12 0l4 4M-2 5l5-2M-9 12l6 1M6 11l5-3M17 9l3 2",
      NONE,
      "cream-dark",
      3.5,
    ],
  ],
  pasta: [
    [
      "M-24-15L-5-6Q0-8 5-6L24-15 20-9 24-5 20 0 24 5 20 9 24 15 5 6Q0 8-5 6L-24 15-20 9-24 5-20 0-24-5-20-9Z",
      "yellow-light",
      "yellow-dark",
      2,
    ],
    [
      "M-3-6Q-5 0-3 6M3-6Q5 0 3 6M-9-5L-17-8M-9 5L-17 8M9-5L17-8M9 5L17 8",
      NONE,
      "yellow-dark",
      2,
    ],
  ],
  noodles: [
    [NOODLE, NONE, "yellow-dark", 7.5],
    [NOODLE, NONE, "yellow-light", 4.5],
  ],
  bread: [
    [
      "M-16 21Q-20 21-20 16V1C-29-7-22-21-10-20H10C22-21 29-7 20 1V16Q20 21 16 21Z",
      "crumb",
      "crust",
      4,
    ],
    [
      ovals(
        [
          [-8, -8],
          [6, -4],
          [-5, 8],
          [9, 9],
        ],
        2,
        1.6,
      ),
      "crust",
    ],
  ],
  cheese: [
    ["M-24 3L16-17Q25-10 24 3Z", "yellow-light"],
    ["M-24 3H24V19H-24Z", "yellow"],
    ["M-24 3L16-17Q25-10 24 3V19H-24ZM-24 3H24", NONE, "yellow-dark", 2.5],
    [
      ovals(
        [
          [-12, 11],
          [5, 10],
          [16, 14],
        ],
        3.5,
      ),
      "yellow-dark",
    ],
  ],
  cream: [
    [
      "M4-25C2-14 21-10 24 6 27 19 15 22 0 22-15 22-27 19-24 6-21-9-4-10 4-25Z",
      "cream",
      "cream-dark",
      2.5,
    ],
    [
      "M1-13Q8-6 21-1M-9-7Q0 6 24 9M-19-1Q-10 14 12 21M-24 9Q-18 17-9 21",
      NONE,
      "cream-dark",
      2.5,
    ],
  ],
  butter: [
    ["M-24-2L-8-13H24V6L9 17H-24Z", "yellow", "yellow-dark", 2],
    ["M-24-2L-8-13H24L9-2Z", "yellow-light", "yellow-dark", 2],
    ["M9-2V17", NONE, "yellow-dark", 2],
  ],

  // Fruit
  apple: [
    ["M0-12Q0-20 5-24", NONE, "brown-dark", 4],
    ["M4-16Q10-26 21-22 17-12 4-16Z", "leaf"],
    [
      "M0-12C10-19 24-13 22 2 20 15 10 24 0 19-10 24-20 15-22 2-24-13-10-19 0-12Z",
      "red",
    ],
    ["M-15 0Q-15-8-9-10", NONE, "red-light", 4.5],
  ],
  banana: [
    [
      "M-22-15Q-16-20-13-14C-9 4 6 9 22 4 27 5 26 10 23 12 4 24-20 13-22-15Z",
      "yellow",
      "yellow-dark",
      2,
    ],
    ["M-17-9C-13 8 4 14 20 9", NONE, "yellow-dark", 2],
    ["M-19-16l-1-5M22 8h1", NONE, "brown-dark", 5],
  ],
  orange: slice("orange", "orange"),
  lemon: slice("yellow", "lemon"),
  lime: slice("leaf", "leaf-light"),
  strawberry: [
    ["M0 24C-14 16-23 1-18-9-12-17 12-17 18-9 23 1 14 16 0 24Z", "red"],
    [
      ovals(
        [
          [-9, -2],
          [0, 2],
          [9, -2],
          [-5, 9],
          [5, 9],
          [0, 17],
        ],
        1.6,
        2.3,
      ),
      "yellow-light",
    ],
    ["M0-10L-15-7-9-14-15-20-5-18 0-25 5-18 15-20 9-14 15-7Z", "leaf"],
  ],
  blueberry: [
    [
      ovals(
        [
          [-10, 6],
          [11, 8],
          [1, -10],
        ],
        11,
      ),
      "blue",
      "blue-dark",
      1.5,
    ],
    [
      ovals(
        [
          [-9, 4],
          [12, 6],
          [2, -12],
        ],
        4,
      ),
      "blue-dark",
    ],
    ["M-18 6q0-6 4-7M3 8q0-6 4-7M-7-10q0-6 4-7", NONE, "blue-light", 3],
  ],
  raspberry: [
    [
      ovals(
        [
          [-9, -7],
          [0, -9],
          [9, -7],
          [-10, 2],
          [10, 2],
          [-5, 10],
          [5, 10],
          [0, 17],
          [0, 2],
        ],
        6.8,
      ),
      "magenta",
      "magenta-dark",
      1.2,
    ],
    [
      ovals(
        [
          [-10, -9],
          [-1, -11],
          [8, -9],
          [-11, 0],
          [9, 0],
          [-6, 8],
          [4, 8],
          [-1, 0],
        ],
        1.9,
      ),
      "magenta-light",
    ],
    ["M0-13L-11-15-5-18-6-25 0-20 6-25 5-18 11-15Z", "leaf"],
  ],
  cherry: [
    ["M-10 6Q-7-12 8-22M12 8Q14-10 8-22", NONE, "leaf-dark", 3],
    ["M8-22Q18-28 25-19 15-14 8-22Z", "leaf"],
    [
      ovals(
        [
          [-11, 11],
          [12, 13],
        ],
        10.5,
      ),
      "cherry",
    ],
    ["M-17 9q1-4 5-5M6 11q1-4 5-5", NONE, "red-light", 3.5],
  ],
  peach: [
    ["M2-16Q11-27 23-20 17-10 2-16Z", "leaf"],
    [
      "M0-15C14-20 25-8 22 5 19 19 8 23 0 21-13 23-24 12-22-2-20-14-10-19 0-15Z",
      "peach",
    ],
    ["M9-15C23-14 26 0 21 8 16 19 6 22 0 21 14 13 16-2 9-15Z", "red-light"],
    ["M0-15Q-9 0-1 13", NONE, "orange-dark", 2.5],
  ],
  pear: [
    ["M0-19Q0-24 5-26", NONE, "brown-dark", 4],
    [
      "M0-20C10-20 8-8 12-1 24 12 15 24 0 24-15 24-24 12-12-1-8-8-10-20 0-20Z",
      "pear",
      "olive",
      2,
    ],
    ["M-12 10Q-12 4-8 0", NONE, "green-pale", 4],
    [
      ovals(
        [
          [5, 6],
          [9, 12],
          [2, 15],
        ],
        1.3,
      ),
      "olive",
    ],
  ],
  pineapple: [
    ["M0-5L-13-15-7-15-10-25-2-19 0-27 2-19 10-25 7-15 13-15Z", "leaf"],
    [oval(0, 9, 14, 16), "yellow", "orange-dark", 2],
    ["M-11 0L8 21M-4-6L14 12M11 0L-8 21M4-6L-14 12", NONE, "orange-dark", 2],
  ],
  mango: [
    ["M-13-12Q-16-18-15-22", NONE, "brown-dark", 4],
    ["M-14-18Q-2-29 14-22 4-11-14-18Z", "leaf"],
    [
      "M-19-9C-8-21 13-17 20-2 27 14 13 25-3 22-20 19-28 3-19-9Z",
      "mango",
      "orange-dark",
      2,
    ],
    ["M-18-8C-8-20 13-16 19-1 22 9 17 15 11 18 14 6-2-8-18-8Z", "red-light"],
    ["M-15 2Q-14 10-6 14", NONE, "yellow-light", 3.5],
  ],
  grapes: [
    ["M0-15V-24M0-20Q9-28 16-20 9-14 0-20", "leaf", "leaf-dark", 2.5],
    [
      ovals(
        [
          [-13, -8],
          [0, -10],
          [13, -8],
          [-7, 2],
          [7, 2],
          [0, 13],
        ],
        7.6,
      ),
      "purple",
      "purple-light",
      1.5,
    ],
    [
      "M-17-10q1-3 3-3M-4-12q1-3 3-3M9-10q1-3 3-3M-11 0q1-3 3-3M3 0q1-3 3-3M-4 11q1-3 3-3",
      NONE,
      "purple-light",
      2,
    ],
  ],
  coconut: [
    [oval(0, 1, 23), "brown", "brown-dark", 3],
    [oval(0, 0, 18), "cream"],
    [oval(0, 1, 11), "coconut-shade"],
    ["M-22 8l-4 3M-17 17l-3 5M22 8l4 3M17 17l3 5", NONE, "brown-dark", 2.5],
  ],
  raisins: [
    [
      "M-22-8Q-17-18-7-13 2-8-5-2-14 5-21 0-25-3-22-8ZM4-11Q12-18 20-11 25-3 16 1 7 3 4-3ZM-9 13Q-7 3 4 6 15 10 9 18-1 24-8 19Z",
      "raisin",
      "purple-dark",
      2,
    ],
    [
      "M-17-7q5-3 9 1M9-7q5-2 9 1M-4 13q5-3 9 1M-16-2q4 0 6-1",
      NONE,
      "raisin-light",
      2.2,
    ],
  ],

  // Herbs, seeds and sweets
  herbs: [
    ["M-20 20Q-4 6 4-8", NONE, "leaf-dark", 3],
    [
      "M4-6C-4-14 2-24 10-26 16-18 14-8 4-6ZM-5 5C-18 6-24-2-24-9-13-12-4-6-5 5ZM-2 7C-2-4 10-8 20-5 19 5 8 13-2 7Z",
      "leaf",
    ],
    ["M5-8L9-20M-7 4L-18-5M0 6L13-1", NONE, "leaf-light", 2],
  ],
  seeds: [
    [
      "M-16-17q8 4 5 12-8 1-9-5 0-4 4-7ZM4-21q7 6 2 13-8 0-8-7 1-4 6-6ZM19-9q5 7-1 13-7-1-7-8 2-4 8-5ZM-6-2q8 4 5 12-8 1-9-5 0-4 4-7ZM11 6q7 6 2 13-8 0-8-7 1-4 6-6ZM-18 8q8 4 5 12-8 1-9-5 0-4 4-7Z",
      "seed",
      "wood-dark",
      2,
    ],
  ],
  nuts: [
    [
      "M-23 9C-25-3-12-6-7-9-3-13 0-24 12-21 25-17 23-2 14 3 7 6 7 10 2 16-6 24-21 20-23 9Z",
      "wood",
      "wood-dark",
      2.5,
    ],
    [
      "M-17 6l5 5M-12 0l12 11M-6 16l-4-4M4-13l12 11M10-17l8 8M-1-6l8 7",
      NONE,
      "wood-dark",
      2,
    ],
  ],
  chocolate: [
    [box(-21, -21, 42, 42, 4), "cocoa", "cocoa-dark", 2.5],
    [
      box(-17, -17, 15, 15, 2) +
        box(2, -17, 15, 15, 2) +
        box(-17, 2, 15, 15, 2) +
        box(2, 2, 15, 15, 2),
      "cocoa-light",
    ],
    ["M-14-6V-14H-6M5-6V-14H13M-14 13V5H-6M5 13V5H13", NONE, "brown-light", 2],
  ],
  syrup: [
    ["M8-6Q22-10 21 3 20 13 9 13", NONE, "cream-dark", 4],
    [
      "M-6-24H6V-13Q14-8 14 2V18Q14 24 8 24H-8Q-14 24-14 18V2Q-14-8-6-13Z",
      "syrup",
      "brown-dark",
      2.5,
    ],
    [box(-7, -26, 14, 7, 2), "red"],
    [box(-9, 2, 18, 14, 2), "cream"],
    ["M0 5l2 3 4-1-2 4-4 3-4-3-2-4 4 1Z", "red"],
  ],
};

/** A map, because a word comes from outside and an object also has `constructor`. */
export const PIECES = new Map(Object.entries(pieces));
