import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Recipe } from "../api";
import type { Unsettled } from "../BundleImport";
import type { Answer, PickedFood } from "../recipes/useUses";
import type { Found } from "../recipes/useWords";
import type { CardRecipe } from "../recipes/words";
import type { RecipeTag } from "../tags/tags";
import type { Change } from "../stock/useCorrections";

type Shown = {
  /** Whether Recipes lists the archived ones too. */
  archived: boolean;
  /** What was last searched for in Foods, so Back finds it again. */
  foodSearch: string;
  /** Until the app reloads, a refused or lost wake lock is not asked for again. */
  keepAwake: boolean;
  /** What kitchen view was opened for. It never carries over to anything else. */
  kitchenFor: string | null;
  /** The last request got no answer. */
  cutOff: boolean;
  /** Goes up with each `lookAgain`. */
  looks: number;
};

/** Recipes as it was left, so Back finds it again. */
type Library = {
  search: string;
  /** What the server last found for the words in the box. */
  found: Found | null;
  show: string;
  /** The foods that the recipes have to use, and what the server last said of them. */
  foods: PickedFood[];
  uses: Answer | null;
  /** The tags that the recipes have to have. */
  tags: RecipeTag[];
  /** The visit of the page whose address named a food. */
  linked: string;
  recipes: CardRecipe[] | null;
  /** The recipe at the top of the screen and how far down that was, on which visit of the page. */
  place: { at: string; id: string; top: number } | null;
  /** Reads the page on screen again, for a request that ended after its own page was left. */
  look: (() => void) | null;
};

/** The Stock page while it is open, for an Undo or a save that ends after its own visit. */
type StockPage = {
  send: (change: Change) => Promise<void>;
  look: (foods: string[]) => void;
};

/** The tags of the recipe on screen, for a change of them that ends after its own visit. */
type TagsPage = { recipe: string; got: (tags: RecipeTag[]) => void };

type Visit = Shown & {
  update: (change: Partial<Shown>) => void;
  /** Reads again what failed, and what the household cooks. */
  lookAgain: () => void;
  /** A recipe that was just saved, for the page about to open it. */
  saved: RefObject<Recipe | null>;
  library: RefObject<Library>;
  stockPage: RefObject<StockPage | null>;
  tagsPage: RefObject<TagsPage | null>;
  /** The recipe that opens on its diagram next, because that was just accepted. */
  diagramOf: RefObject<string>;
  /** The address of the evaluation tool that was just closed, for the focus on its button. */
  closedTool: RefObject<string>;
  /** Imports of evaluation cases without an answer. Sent again with its key, none is saved twice. */
  unsettledImports: RefObject<Unsettled[]>;
  signOut: () => void;
};

const VisitContext = createContext<Visit | null>(null);

/** What outlives a page, until the person changes or the app reloads. */
export function useVisit() {
  const visit = useContext(VisitContext);
  if (!visit) throw new Error("A page needs a VisitProvider");
  return visit;
}

export function VisitProvider({
  signOut,
  children,
}: {
  signOut: () => void;
  children: ReactNode;
}) {
  const [shown, setShown] = useState<Shown>({
    archived: false,
    foodSearch: "",
    keepAwake: true,
    kitchenFor: null,
    cutOff: false,
    looks: 0,
  });
  const saved = useRef<Recipe | null>(null);
  const library = useRef<Library>({
    search: "",
    found: null,
    show: "",
    foods: [],
    uses: null,
    tags: [],
    linked: "",
    recipes: null,
    place: null,
    look: null,
  });
  const stockPage = useRef<StockPage | null>(null);
  const tagsPage = useRef<TagsPage | null>(null);
  const diagramOf = useRef("");
  const closedTool = useRef("");
  const unsettledImports = useRef<Unsettled[]>([]);
  const update = useCallback(
    (change: Partial<Shown>) =>
      setShown((before) => ({ ...before, ...change })),
    [],
  );
  const lookAgain = useCallback(
    () => setShown((before) => ({ ...before, looks: before.looks + 1 })),
    [],
  );
  const visit = useMemo(
    () => ({
      ...shown,
      update,
      lookAgain,
      saved,
      library,
      stockPage,
      tagsPage,
      diagramOf,
      closedTool,
      unsettledImports,
      signOut,
    }),
    [shown, update, lookAgain, signOut],
  );
  return (
    <VisitContext.Provider value={visit}>{children}</VisitContext.Provider>
  );
}
