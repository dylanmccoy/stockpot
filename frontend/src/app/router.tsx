import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { AppShell } from "./AppShell";
import { RequireAuth } from "./RequireAuth";
import Login from "../pages/Login";
import RecipeList from "../pages/RecipeList";
import RecipeDetail from "../pages/RecipeDetail";
import RecipeForm from "../pages/RecipeForm";
import Inventory from "../pages/Inventory";
import GroceryLists from "../pages/GroceryLists";
import GroceryListDetail from "../pages/GroceryListDetail";
import History from "../pages/History";
import Meals from "../pages/Meals";
import Cooking from "../pages/Cooking";
import {
  ConversionStart,
  ConversionReview,
  ConversionProvenance,
} from "../pages/ConversionDrafts";
import NotFound from "../pages/NotFound";

// Dev-only primitive gallery. The `import()` sits in a dead branch under a
// production build, so its chunk is dropped entirely.
const DevComponentsRoute = import.meta.env.DEV
  ? lazy(() => import("../pages/dev/ComponentsDemo"))
  : null;
const RecipePrototype = import.meta.env.DEV
  ? lazy(() => import("../pages/dev/RecipePrototype"))
  : null;

// Classic component routing (docs/frontend/spec.md §3). TanStack Query owns data;
// there are no data-router loaders/actions.
export function AppRouter() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      {RecipePrototype && (
        <Route
          path="/dev/recipe-prototype"
          element={
            <Suspense fallback={null}>
              <RecipePrototype />
            </Suspense>
          }
        />
      )}

      {DevComponentsRoute && (
        <Route
          path="/dev/components"
          element={
            <Suspense fallback={null}>
              <DevComponentsRoute />
            </Suspense>
          }
        />
      )}

      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route path="/" element={<RecipeList />} />
        <Route path="/conversions/new" element={<ConversionStart />} />
        <Route path="/conversions/:id" element={<ConversionReview />} />
        <Route
          path="/recipes/:id/provenance"
          element={<ConversionProvenance />}
        />
        <Route path="/recipes/new" element={<RecipeForm mode="create" />} />
        <Route path="/recipes/:id" element={<RecipeDetail />} />
        <Route path="/recipes/:id/edit" element={<RecipeForm mode="edit" />} />
        <Route path="/inventory" element={<Inventory />} />
        <Route path="/groceries" element={<GroceryLists />} />
        <Route path="/groceries/:id" element={<GroceryListDetail />} />
        <Route path="/history" element={<History />} />
        <Route path="/meals" element={<Meals />} />
        <Route path="/cooking" element={<Cooking />} />

        <Route path="/cooking/:sessionId" element={<Cooking />} />
      </Route>

      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
