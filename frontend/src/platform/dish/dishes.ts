import { PIECES } from "./pieces";
import { around, box, NONE, oval, ovals, type Shape } from "./shapes";

/** Shapes drawn around 0,0 and put somewhere. */
export type Placed = {
  at: readonly [x: number, y: number, size?: number, turn?: number];
  shapes: readonly Shape[];
};
export type Part = Shape | Placed;

type Spot = readonly [x: number, y: number];

export type Look = {
  vessel: keyof typeof VESSELS;
  food: readonly Part[];
  /** Drawn over the ingredients. */
  over?: readonly Part[];
  /** Where ingredients can lie, the best places first. Without it they spread over a circle. */
  spots?: readonly Spot[];
  /** That circle. */
  spread?: readonly [x: number, y: number, r: number];
  /** How large an ingredient is. */
  size?: number;
  /** Ingredients of one kind lie together. */
  sorted?: true;
  /** Cream is a swirl on top, not a dollop. */
  swirl?: true;
};

const place = (
  shapes: readonly Shape[],
  spots: ReadonlyArray<Placed["at"]>,
): Placed[] => spots.map((at) => ({ at, shapes }));

const HANDLE = "M232 68L271 29";
const EARS = "M34 122Q11 122 11 150T34 178M266 122Q289 122 289 150T266 178";

/** All in a square of 300. A card shows about 20 to 255 across and 30 to 220 down. */
export const VESSELS = {
  plate: [
    [oval(150, 150, 130), "rim"],
    [oval(150, 150, 122), "plate"],
    [oval(150, 150, 96), NONE, "rim", 3],
  ],
  /** Room for a fork and a knife beside it. */
  setting: [
    [oval(150, 150, 104), "rim"],
    [oval(150, 150, 97), "plate"],
    [oval(150, 150, 78), NONE, "rim", 3],
    ["M24 60v36q0 12 10 12t10-12V60M34 60V240", NONE, "steel", 7],
    ["M268 240V62Q286 74 284 140H268", "steel", "steel", 7],
  ],
  bowl: [
    [oval(150, 150, 130), "rim"],
    [oval(150, 150, 116), "glaze"],
    [oval(150, 150, 108), "edge"],
    [oval(150, 150, 100), "food"],
  ],
  // The rim differs from the pan only on a dark page.
  pan: [
    [HANDLE, NONE, "pan-rim", 40],
    [oval(150, 150, 130), "pan-rim"],
    [HANDLE, NONE, "pan", 26],
    [oval(150, 150, 122), "pan"],
    [oval(150, 150, 114), "edge"],
    [oval(150, 150, 106), "food"],
  ],
  pot: [
    [EARS, NONE, "rim", 17],
    [oval(150, 150, 126), "rim"],
    [oval(150, 150, 112), "shade"],
    [oval(150, 150, 104), "edge"],
    [oval(150, 150, 97), "food"],
  ],
  oven: [
    [EARS, NONE, "rim", 17],
    [box(22, 42, 256, 216, 44), "rim"],
    [box(35, 55, 230, 190, 34), "glaze"],
    [box(42, 62, 216, 176, 28), "edge"],
    [box(49, 69, 202, 162, 23), "food"],
  ],
  tray: [
    [box(18, 44, 264, 212, 36), "steel-dark"],
    [box(28, 54, 244, 192, 28), "steel"],
  ],
  board: [
    [oval(150, 150, 130), "wood-dark"],
    [oval(150, 147, 126), "wood"],
    [
      "M42 105Q150 84 258 105M28 160Q150 140 272 160M48 218Q150 200 252 218",
      NONE,
      "wood-dark",
      2.5,
    ],
  ],
} satisfies Record<string, readonly Shape[]>;

const SPOON: Shape[] = [
  ["M276 24L212 88", NONE, "steel-dark", 13],
  ["M276 24L212 88", NONE, "steel", 9],
  ["M208 92L198 102", NONE, "steel", 30],
];
const GRAINS =
  "M88 108l9-5M112 84l5 9M140 72l10 3M178 80l8 6M206 104l3 10M222 140l-8 7M216 178l-9 5M190 210l-6-8M156 226l-10-2M118 214l-6-8M86 184l8-5M74 146l3 10M108 128l9 4M132 108l8-6M164 104l9 5M190 132l-4 9M188 170l-9 3M158 190l-9-4M124 176l-3-9M102 158l9-1M146 132l9 4M168 152l-5 8M136 156l-8 4";

const FLORET: Shape[] = [
  ["M-6 4L-3 26H5L8 4Z", "edge"],
  [
    ovals(
      [
        [-15, 0],
        [15, 0],
        [-8, -13],
        [9, -13],
        [0, 1],
      ],
      13,
    ),
    "food",
    "edge",
    2.5,
  ],
  ["M-14-4q4-5 8-3M4-14q4-5 8-3M2 2q4-4 7-2", NONE, "shine", 3],
];
const DUMPLING: Shape[] = [
  [
    "M-46 14C-44-22-20-36 0-36S44-22 46 14Q24 30 0 30T-46 14Z",
    "food",
    "edge",
    4,
  ],
  [
    "M-46 14Q-30 2-24-14M-28 21Q-14 4-10-20M0 24Q4 4 4-24M28 21Q24 6 18-18",
    NONE,
    "edge",
    3.5,
  ],
  ["M-32-8Q-22-24-8-28", NONE, "shine", 5],
];
const MUFFIN: Shape[] = [
  ["M-34 4H34L25 46Q0 54-25 46Z", "rim"],
  ["M-20 8L-15 47M-7 8L-5 50M7 8L5 50M20 8L15 47", NONE, "shade", 4],
  [
    "M-42 0C-50-16-34-22-30-28-24-46 24-46 30-28 34-22 50-16 42 0 36 14 24 6 16 10 6 15-6 15-16 10-24 6-36 14-42 0Z",
    "food",
    "edge",
    4,
  ],
  ["M-28-18Q-22-32-8-35", NONE, "shine", 5],
];
const COOKIE: Shape[] = [
  [oval(0, 0, 38, 37), "food", "edge", 5],
  ["M-24-10l8 4M8-26l-3 8M22 6l-8 5M-8 24l5-7M-2 2l6 3", NONE, "edge", 3.5],
];
const BAR: Shape[] = [
  [box(-34, -24, 68, 66, 7), "edge"],
  [box(-34, -34, 68, 64, 7), "food"],
  ["M-24-24H4", NONE, "shine", 4],
];
const SCOOP: Shape[] = [
  [
    "M-46 14C-52-24-26-46 0-46S52-24 46 14C42 28 32 18 24 24 14 32 8 22 0 28-10 32-16 20-26 24-34 28-44 26-46 14Z",
    "food",
    "edge",
    4,
  ],
  ["M-30-8Q-26-28-8-33", NONE, "shine", 6],
];
const CHIP: Shape[] = [
  ["M-24 18Q0 24 24 18 14-4 0-24-14-4-24 18Z", "golden", "golden-dark", 3],
  ["M-6 4h.1M7 9h.1M1-8h.1", NONE, "golden-dark", 4],
];

/** What each dish type looks like. */
const dishes: Record<string, Look> = {
  soup: {
    vessel: "bowl",
    food: [
      ["M68 142Q74 92 118 74M80 188Q92 210 114 222", NONE, "shine", 6],
      ...SPOON,
    ],
    spread: [142, 156, 78],
    swirl: true,
  },
  stew: {
    vessel: "pot",
    food: [
      [
        ovals(
          [
            [96, 108],
            [152, 88],
            [206, 122],
            [120, 164],
            [184, 176],
            [92, 200],
            [150, 222],
            [218, 206],
          ],
          23,
          18,
        ),
        "edge",
      ],
      [
        "M82 103q8-9 20-7M138 83q8-9 20-7M192 117q8-9 20-7M106 159q8-9 20-7M170 171q8-9 20-7",
        NONE,
        "shine",
        5,
      ],
    ],
    spread: [150, 150, 76],
    swirl: true,
  },
  curry: {
    vessel: "pan",
    food: [["M62 146Q68 92 114 70M84 212Q104 236 134 242", NONE, "shine", 6]],
    spread: [150, 150, 84],
    swirl: true,
  },
  stir_fry: {
    vessel: "pan",
    food: [
      [GRAINS, NONE, "edge", 6],
      ["M8 44L74 96", NONE, "wood-dark", 17],
      ["M8 44L74 96", NONE, "wood", 12],
      ["M66 104L82 80 122 106 98 138Z", "wood", "wood-dark", 4],
    ],
    spread: [160, 158, 82],
  },
  salad: {
    vessel: "bowl",
    food: [
      [ovals(around(12, 82), 25), "food", "edge", 4],
      [ovals(around(7, 46, 150, 150, 0.4), 27), "food", "edge", 4],
      [oval(150, 150, 34), "food"],
      [
        "M86 92l22 22M64 158l28-4M106 224l14-26M194 222l-14-26M236 146l-28 4M206 84l-20 24M146 64l2 28",
        NONE,
        "glaze",
        4,
      ],
    ],
    spread: [150, 150, 84],
  },
  pasta: {
    vessel: "plate",
    food: [
      [
        "M76 172A78 78 0 1 1 214 194M92 206A78 78 0 0 0 180 222",
        NONE,
        "edge",
        13,
      ],
      ["M92 142A62 62 0 1 1 146 211M112 196Q92 180 90 162", NONE, "food", 13],
      [
        "M196 158A47 47 0 1 1 168 107M190 130Q198 142 197 154",
        NONE,
        "edge",
        13,
      ],
      [
        "M120 158A32 32 0 1 1 172 173M160 181Q142 184 130 174",
        NONE,
        "food",
        13,
      ],
      ["M164 152A15 15 0 1 1 156 137", NONE, "edge", 12],
    ],
    spread: [150, 150, 66],
    size: 0.88,
  },
  noodles: {
    vessel: "bowl",
    food: [
      ...[0, 1, 2, 3, 4].map((row): Shape => [
        `M${66 + Math.abs(row - 2) * 8} ${108 + row * 24}q21-24 42 0t42 0 42 0 ${42 - Math.abs(row - 2) * 14} 0`,
        NONE,
        row % 2 ? "yellow-light" : "noodle",
        12,
      ]),
      ["M14 92L276 30M10 74L272 14", NONE, "wood-dark", 11],
      ["M14 92L276 30M10 74L272 14", NONE, "sausage", 7],
    ],
    spots: [
      [108, 126],
      [190, 118],
      [150, 168],
      [90, 178],
      [206, 172],
      [146, 118],
      [120, 214],
      [178, 214],
      [222, 140],
      [70, 142],
    ],
  },
  rice: {
    vessel: "bowl",
    food: [
      [GRAINS, NONE, "edge", 8],
      [GRAINS, NONE, "glaze", 5],
    ],
    spread: [150, 150, 78],
  },
  bowl: {
    vessel: "bowl",
    food: [
      ["M150 150L52 130A100 100 0 0 1 198 62Z", "glaze"],
      ["M150 150L246 178A100 100 0 0 1 92 231Z", "edge"],
      [
        "M84 106l8-6M104 122l8 5M112 82l8 5M138 72l9-3M166 78l5 8M132 104l9 3M156 112l6-7M76 128l9 1M126 128l9-2",
        NONE,
        "edge",
        5,
      ],
      [
        "M150 150L52 130M150 150L198 62M150 150L246 178M150 150L92 231",
        NONE,
        "shade",
        4,
      ],
    ],
    spots: around(12, 62, 150, 150, 3.4),
    size: 0.92,
    sorted: true,
  },
  plate: {
    vessel: "setting",
    food: [
      [
        "M88 158C80 122 108 94 142 96 178 88 214 112 214 148 220 186 186 210 152 206 120 212 92 192 88 158Z",
        "food",
        "edge",
        5,
      ],
      ["M104 146Q110 118 138 112", NONE, "shine", 6],
    ],
    spots: [
      [128, 134],
      [174, 138],
      [148, 176],
      [106, 176],
      [192, 176],
      [150, 106],
      [110, 108],
      [192, 108],
      [150, 208],
    ],
    size: 0.9,
  },
  roast: {
    vessel: "tray",
    food: [
      [
        "M62 152C60 104 104 92 152 92 206 92 244 112 242 154 240 196 200 212 150 210 100 212 64 196 62 152Z",
        "food",
        "edge",
        6,
      ],
      [oval(80, 152, 20, 42), "pink-light", "edge", 5],
      [
        "M122 94Q108 150 122 210M156 92Q142 150 156 210M190 94Q178 150 190 208M102 152Q170 140 240 152",
        NONE,
        "cream",
        4,
      ],
      ["M118 112Q134 104 150 104", NONE, "shine", 6],
    ],
    spots: [
      [58, 86],
      [114, 74],
      [170, 74],
      [226, 86],
      [60, 218],
      [116, 230],
      [172, 230],
      [230, 216],
    ],
    size: 0.95,
  },
  casserole: {
    vessel: "oven",
    food: [
      [
        ovals(
          [
            [92, 100],
            [150, 92],
            [214, 108],
            [126, 140],
            [190, 152],
            [222, 200],
            [160, 210],
          ],
          19,
          12,
        ),
        "edge",
      ],
      ["M66 90Q72 80 84 80M118 78H160", NONE, "shine", 6],
      ["M49 168H92Q104 168 104 180V231H72Q49 231 49 208Z", "plate"],
      ["M49 168H92Q104 168 104 180V231H92V186Q92 180 86 180H49Z", "edge"],
    ],
    spots: [
      [92, 116],
      [152, 112],
      [210, 124],
      [134, 164],
      [190, 174],
      [148, 210],
      [214, 218],
      [116, 90],
      [182, 88],
      [70, 142],
    ],
  },
  skewers: {
    vessel: "plate",
    food: [
      ["M34 150L190 34M54 214L246 72M108 256L262 142", NONE, "wood-dark", 7],
      ["M34 150L190 34M54 214L246 72M108 256L262 142", NONE, "wood", 3],
      ...place(
        [
          [box(-23, -20, 46, 40, 13), "food", "edge", 4],
          ["M-12-8H4", NONE, "shine", 5],
        ],
        [
          [74, 120, 1, -36],
          [144, 68, 1, -36],
          [126, 161, 1, -36],
          [198, 108, 1, -36],
          [148, 226, 1, -36],
          [218, 175, 1, -36],
        ],
      ),
    ],
    spots: [
      [109, 94],
      [162, 134],
      [90, 187],
      [183, 200],
      [234, 81],
      [250, 151],
    ],
    size: 0.9,
  },
  sandwich: {
    vessel: "plate",
    food: [
      [
        "M46 186H254V204Q254 214 244 214H56Q46 214 46 204Z",
        "crumb",
        "crust",
        5,
      ],
      [
        "M44 138H256V166Q244 188 230 172 216 190 202 174 188 190 174 174 160 190 146 174 132 190 118 174 104 190 90 174 76 190 62 174 50 184 44 166Z",
        "food",
        "edge",
        4,
      ],
      ["M46 114L150 46 254 114Z", "crumb", "crust", 7],
      [
        "M46 114H254V132Q254 138 248 138H52Q46 138 46 132Z",
        "crumb",
        "crust",
        5,
      ],
      ["M118 94h.1M150 72h.1M176 98h.1M146 102h.1", NONE, "crust", 5],
    ],
    spots: [
      [74, 158],
      [116, 158],
      [158, 158],
      [200, 158],
      [238, 160],
      [96, 160],
    ],
    size: 0.82,
  },
  burger: {
    vessel: "plate",
    food: [
      ["M54 200H246Q248 236 214 238H86Q52 236 54 200Z", "bun", "crust", 4],
      [box(48, 172, 204, 32, 16), "food", "edge", 5],
      ["M70 184H130", NONE, "shine", 5],
      [
        "M52 134C50 82 100 58 150 58S250 82 248 134Q248 144 236 144H64Q52 144 52 134Z",
        "bun",
        "crust",
        4,
      ],
      [
        "M106 92l7-4M140 78l8-1M178 84l7 3M208 106l5 5M128 112l8-2M166 108l8 2M88 116l6-4",
        NONE,
        "cream",
        6,
      ],
    ],
    spots: [
      [74, 158],
      [124, 158],
      [174, 158],
      [224, 158],
      [150, 158],
      [98, 158],
    ],
    size: 0.78,
  },
  taco: {
    vessel: "plate",
    food: [
      [
        "M36 200A114 114 0 0 1 264 200Q264 212 250 212H50Q36 212 36 200Z",
        "yellow",
        "yellow-dark",
        4,
      ],
      [
        ovals(
          [
            [58, 156],
            [78, 124],
            [108, 102],
            [144, 92],
            [180, 96],
            [212, 116],
            [234, 146],
            [244, 176],
            [50, 184],
          ],
          19,
        ),
        "food",
        "edge",
        3.5,
      ],
    ],
    over: [
      [
        "M46 214A104 104 0 0 1 254 214Q254 230 236 230H64Q46 230 46 214Z",
        "yellow",
        "yellow-dark",
        4,
      ],
      [
        "M96 176h.1M130 150h.1M166 164h.1M206 178h.1M120 202h.1M156 196h.1M196 212h.1M80 212h.1",
        NONE,
        "yellow-dark",
        6,
      ],
      ["M66 190Q80 148 122 130", NONE, "yellow-light", 6],
    ],
    spots: [
      [88, 112],
      [150, 86],
      [208, 110],
      [118, 94],
      [180, 92],
      [60, 146],
      [238, 146],
    ],
    size: 0.86,
  },
  wrap: {
    vessel: "plate",
    food: [
      ["M112 112L78 214M206 112L206 222", NONE, "crust", 92],
      ["M112 112L78 214M206 112L206 222", NONE, "crumb", 85],
      [
        "M72 178h.1M98 204h.1M58 212h.1M192 184h.1M220 206h.1M206 240h.1M100 172h.1M226 170h.1",
        NONE,
        "crust",
        6,
      ],
      [
        ovals(
          [
            [114, 102],
            [206, 102],
          ],
          45,
          40,
        ),
        "crumb",
        "crust",
        4,
      ],
      [
        ovals(
          [
            [114, 102],
            [206, 102],
          ],
          36,
          31,
        ),
        "food",
        "edge",
        4,
      ],
    ],
    spots: [
      [104, 94],
      [196, 94],
      [126, 112],
      [218, 112],
      [114, 122],
      [206, 122],
    ],
    size: 0.72,
  },
  pizza: {
    vessel: "board",
    food: [
      [oval(150, 150, 116), "golden", "golden-dark", 4],
      [oval(150, 150, 97), "food", "edge", 4],
      ["M150 34V266M50 92L250 208M50 208L250 92", NONE, "golden-dark", 5],
    ],
    spots: [
      [116, 96],
      [184, 96],
      [86, 150],
      [214, 150],
      [116, 204],
      [184, 204],
      [150, 122],
      [150, 180],
      [132, 150],
      [178, 150],
    ],
    size: 0.95,
  },
  dumplings: {
    vessel: "plate",
    food: [
      ...place(DUMPLING, [
        [104, 98, 1, -20],
        [200, 104, 1, 16],
        [96, 184, 1, -8],
        [190, 202, 1, 10],
      ]),
    ],
    spots: [
      [150, 146],
      [150, 66],
      [56, 140],
      [236, 156],
      [146, 226],
      [150, 104],
      [142, 186],
      [244, 108],
    ],
    size: 0.8,
  },
  eggs: {
    vessel: "pan",
    food: place(PIECES.get("egg") ?? [], [
      [112, 122, 2.1, -10],
      [186, 178, 2.1, 30],
    ]),
    spots: [
      [186, 98],
      [108, 194],
      [150, 76],
      [66, 168],
      [228, 128],
      [150, 226],
      [70, 106],
      [232, 208],
    ],
    size: 0.9,
  },
  vegetables: {
    vessel: "plate",
    food: [
      [
        "M70 212L122 132M96 232L144 150M210 226L160 150M236 200L176 134",
        NONE,
        "edge",
        19,
      ],
      [
        "M70 212L122 132M96 232L144 150M210 226L160 150M236 200L176 134",
        NONE,
        "food",
        13,
      ],
      ...place(FLORET, [
        [104, 100, 1.25, -20],
        [196, 100, 1.25, 20],
        [150, 82, 1.35, 0],
      ]),
    ],
    spots: [
      [150, 142],
      [98, 150],
      [202, 150],
      [128, 196],
      [176, 196],
      [66, 124],
      [234, 124],
      [152, 232],
    ],
  },
  pie: {
    vessel: "plate",
    food: [
      [ovals(around(20, 100), 17), "golden", "golden-dark", 3.5],
      [oval(150, 150, 98), "golden"],
      [oval(150, 150, 84), "food", "edge", 4],
      [
        "M92 88V212M150 66V234M208 88V212M88 92H212M66 150H234M88 208H212",
        NONE,
        "golden-dark",
        19,
      ],
      [
        "M92 88V212M150 66V234M208 88V212M88 92H212M66 150H234M88 208H212",
        NONE,
        "golden",
        13,
      ],
    ],
    spots: [
      [121, 121],
      [179, 121],
      [121, 179],
      [179, 179],
      [150, 150],
      [92, 150],
      [150, 92],
      [208, 150],
      [150, 208],
    ],
    size: 0.82,
  },
  bread: {
    vessel: "board",
    food: [
      [
        "M38 152C34 102 90 76 150 76S266 102 262 152C260 202 208 214 150 214S40 202 38 152Z",
        "food",
        "edge",
        7,
      ],
      [
        "M92 96Q86 130 104 164M140 86Q134 126 154 168M190 88Q186 126 206 162",
        NONE,
        "crumb",
        13,
      ],
      ["M58 136Q62 110 78 102", NONE, "shine", 7],
    ],
    spots: [
      [122, 134],
      [174, 128],
      [222, 142],
      [72, 160],
      [128, 186],
      [186, 186],
      [150, 100],
      [230, 178],
      [92, 192],
    ],
    size: 0.85,
  },
  flatbread: {
    vessel: "board",
    food: [
      [
        "M92 236C58 206 96 128 170 104 234 86 276 108 262 158 246 212 142 270 92 236Z",
        "food",
        "edge",
        5,
      ],
      [
        "M40 196C16 150 66 74 144 52 206 38 244 66 226 114 202 172 74 236 40 196Z",
        "food",
        "edge",
        5,
      ],
      [
        "M70 178l18-10M96 128l16-14M124 158l20-12M150 88l20-8M180 126l14-12M206 82l-10 4M208 178l18-14M150 218l20-8",
        NONE,
        "edge",
        13,
      ],
      ["M54 160Q72 116 112 88M172 66Q190 62 202 66", NONE, "shine", 6],
    ],
    spots: [
      [104, 112],
      [164, 104],
      [128, 146],
      [76, 156],
      [194, 92],
      [142, 78],
      [98, 186],
      [206, 162],
      [160, 200],
    ],
    size: 0.9,
  },
  pancakes: {
    vessel: "plate",
    food: [
      ...place(
        [
          [oval(0, 0, 78), "edge"],
          [oval(0, 0, 70), "food"],
        ],
        [
          [168, 176],
          [138, 160],
          [152, 136],
        ],
      ),
      ["M98 126Q106 98 132 88", NONE, "shine", 7],
    ],
    spots: [
      [108, 112],
      [196, 118],
      [158, 186],
      [112, 164],
      [156, 84],
      [200, 164],
      [76, 142],
      [152, 140],
      [130, 212],
      [228, 148],
    ],
    size: 0.92,
  },
  muffins: {
    vessel: "plate",
    food: place(MUFFIN, [
      [98, 108, 1.08],
      [202, 108, 1.08],
      [150, 186, 1.2],
    ]),
    spots: [
      [98, 92],
      [202, 92],
      [150, 166],
      [120, 110],
      [180, 110],
      [122, 180],
      [178, 180],
      [76, 110],
      [224, 110],
    ],
    size: 0.66,
  },
  cake: {
    vessel: "plate",
    food: [
      [oval(150, 150, 90), "edge"],
      [oval(150, 150, 80), "food"],
      ["M150 150V70M150 150L219 190M150 150L81 190", NONE, "edge", 5],
      ["M88 122Q100 92 132 84", NONE, "shine", 7],
    ],
    spots: [
      [108, 116],
      [190, 114],
      [150, 200],
      [92, 158],
      [208, 158],
      [150, 158],
      [120, 82],
      [182, 82],
      [112, 206],
      [190, 206],
    ],
    size: 0.85,
  },
  cookies: {
    vessel: "plate",
    food: place(COOKIE, [
      [98, 98, 1.05],
      [190, 88, 1.05, 60],
      [150, 156, 1.1, 130],
      [76, 184, 1.05, 200],
      [226, 172, 1.05, 290],
      [160, 236, 1, 20],
    ]),
    spots: [
      [98, 98],
      [190, 88],
      [150, 156],
      [76, 184],
      [226, 172],
      [160, 236],
    ],
    size: 0.88,
  },
  bars: {
    vessel: "plate",
    food: place(BAR, [
      [92, 92, 1.02, -6],
      [170, 84, 1.02, 3],
      [98, 176, 1.02, 4],
      [178, 168, 1.02, -4],
    ]),
    spots: [
      [94, 94],
      [172, 86],
      [100, 176],
      [180, 168],
      [118, 74],
      [196, 62],
      [76, 200],
      [204, 192],
    ],
    size: 0.9,
  },
  pudding: {
    vessel: "plate",
    food: [
      [oval(150, 212, 100, 26), "edge"],
      ["M72 208L102 100H198L228 208Q150 232 72 208Z", "food", "edge", 4],
      [
        "M100 104C98 74 202 74 200 104 206 136 192 142 186 126 180 112 172 118 170 134 166 158 150 156 150 134 148 116 138 118 134 128 126 146 112 144 100 104Z",
        "edge",
      ],
      ["M112 98Q126 86 152 87", NONE, "shine", 6],
      ["M100 160L94 186", NONE, "shine", 7],
    ],
    spots: [
      [150, 82],
      [116, 90],
      [184, 90],
      [72, 218],
      [228, 218],
      [150, 224],
      [110, 230],
      [190, 230],
    ],
    size: 0.85,
  },
  ice_cream: {
    vessel: "plate",
    food: [
      ["M96 150L142 268Q150 280 158 268L204 150Z", "golden", "golden-dark", 5],
      [
        "M108 182L168 246M126 158L184 204M192 182L132 246M174 158L116 204",
        NONE,
        "golden-dark",
        4,
      ],
      ...place(SCOOP, [
        [150, 82, 1.1],
        [112, 136, 1.12],
        [188, 136, 1.12],
      ]),
    ],
    spots: [
      [150, 74],
      [108, 130],
      [192, 130],
      [150, 118],
      [122, 96],
      [178, 96],
      [80, 150],
      [220, 150],
      [150, 152],
    ],
    size: 0.78,
  },
  porridge: {
    vessel: "bowl",
    food: [
      [oval(150, 150, 92), NONE, "cream", 13],
      [
        ovals(
          [
            [104, 118],
            [134, 96],
            [168, 106],
            [94, 158],
            [128, 142],
            [162, 146],
            [198, 150],
            [118, 188],
            [152, 184],
            [186, 190],
            [146, 216],
          ],
          9,
          6,
        ),
        "glaze",
        "edge",
        2.5,
      ],
      ...SPOON,
    ],
    spots: [
      [88, 130],
      [116, 98],
      [84, 172],
      [156, 92],
      [124, 140],
      [112, 206],
      [150, 226],
      [124, 176],
      [164, 134],
      [190, 208],
      [164, 178],
    ],
    size: 0.92,
  },
  dip: {
    vessel: "plate",
    food: [
      ...place(
        CHIP,
        around(10, 100, 150, 150, 0.3).map(([x, y], i): Placed["at"] => [
          x,
          y,
          1.15,
          40 + i * 36,
        ]),
      ),
      [oval(150, 150, 82), "rim"],
      [oval(150, 150, 71), "edge"],
      [oval(150, 150, 65), "food"],
      [
        "M104 160Q104 108 154 108 196 112 194 150 188 184 154 180 130 174 136 152",
        NONE,
        "shine",
        9,
      ],
    ],
    spots: [[150, 150], ...around(6, 42)],
    size: 0.76,
    swirl: true,
  },
  sauce: {
    vessel: "plate",
    food: [
      ["M206 140C268 118 276 204 196 202", NONE, "rim", 17],
      [
        "M62 128Q84 118 116 118H210Q222 222 146 224 82 224 76 160 60 150 40 124 46 112 62 128Z",
        "rim",
      ],
      ["M82 150Q88 206 128 214", NONE, "glaze", 8],
      [
        "M50 124Q74 104 146 104 214 106 212 124 210 144 146 144 74 144 50 124Z",
        "edge",
      ],
      [
        "M62 123Q84 110 146 110 206 112 205 123 200 136 146 137 82 137 62 123Z",
        "food",
      ],
      [
        "M44 122Q30 124 30 150V186Q30 200 40 200T50 186V160Q50 146 62 136Z",
        "food",
        "edge",
        3,
      ],
    ],
    spots: [
      [146, 104],
      [106, 108],
      [186, 108],
      [84, 228],
      [136, 240],
      [196, 232],
      [236, 88],
      [84, 70],
    ],
    size: 0.8,
  },
  jar: {
    vessel: "plate",
    food: [
      [box(82, 78, 136, 166, 28), "glass", "steel-dark", 5],
      [box(91, 100, 118, 136, 20), "food"],
      [box(91, 100, 118, 14, 7), "edge"],
      [box(84, 46, 132, 38, 9), "rim"],
      ["M104 54V76M127 54V76M150 54V76M173 54V76M196 54V76", NONE, "shade", 5],
    ],
    over: [["M104 128V204", NONE, "shine", 9]],
    spots: [
      [128, 140],
      [174, 146],
      [148, 184],
      [116, 212],
      [184, 210],
      [186, 180],
      [112, 176],
    ],
    size: 0.85,
  },
  drink: {
    vessel: "plate",
    food: [
      ["M168 128L204 22", NONE, "rim", 13],
      [
        "M88 58H212L196 238Q194 248 184 248H116Q106 248 104 238Z",
        "glass",
        "steel-dark",
        5,
      ],
      ["M95 88H205L192 232Q191 240 182 240H118Q109 240 108 232Z", "food"],
      [oval(150, 88, 55, 9), "edge"],
      ["M108 108l28-7 7 28-28 7ZM152 116l28 6-6 28-28-6Z", "glaze"],
    ],
    over: [["M112 134L119 214", NONE, "shine", 8]],
    spots: [
      [138, 160],
      [170, 190],
      [210, 62],
      [132, 208],
      [164, 142],
      [126, 118],
      [150, 226],
    ],
    size: 0.85,
  },
};

export const DISHES = new Map(Object.entries(dishes));

/** The empty plate, for a dish without words or with a type we do not know. */
export const EMPTY: Look = { vessel: "plate", food: [], spots: [] };
