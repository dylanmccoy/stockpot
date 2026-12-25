import { Navigate, Route, Routes } from "react-router-dom";
import { Cooking } from "./Cooking";
import { CheckDiagram } from "./CheckDiagram";
import { ConvertRecipe } from "./ConvertRecipe";
import { EditRecipe } from "./EditRecipe";
import {
  ChallengeCases,
  CompareModels,
  Evaluations,
  ExportCases,
  ImportCases,
  TrainingExamples,
} from "./Evaluations";
import { Finish } from "./Finish";
import { Food } from "./Food";
import { Foods } from "./Foods";
import { ImportText } from "./ImportText";
import { Imports } from "./Imports";
import { Meals } from "./Meals";
import { NewRecipe } from "./NewRecipe";
import { NotFound } from "./NotFound";
import { MealCooks, RecipeCooks } from "./PastCooks";
import { Pictures } from "./Pictures";
import { Recipe } from "./Recipe";
import { RecipeHistory } from "./RecipeHistory";
import { RecipeText } from "./RecipeText";
import { Recipes } from "./Recipes";
import { SavedMeals } from "./SavedMeals";
import { Settings } from "./Settings";
import { Shopping } from "./Shopping";
import { Stock } from "./Stock";
import { ViewRecipe } from "./ViewRecipe";
import { WhatItLearned } from "./WhatItLearned";

/** Every address and its page. An address holds the ID of a record, never what a cook wrote. */
export const Pages = () => (
  <Routes>
    <Route path="/" element={<Navigate to="/recipes" replace />} />
    <Route path="/platform.html" element={<Navigate to="/recipes" replace />} />
    <Route path="/recipes" element={<Recipes />} />
    <Route path="/recipes/new" element={<NewRecipe />} />
    <Route path="/recipes/import-text" element={<ImportText />} />
    <Route path="/recipes/:id" element={<Recipe />}>
      <Route index element={<ViewRecipe />} />
      <Route path="edit" element={<EditRecipe />} />
      <Route path="history" element={<RecipeHistory />} />
      <Route path="diagram/:draft" element={<CheckDiagram />} />
      <Route path="cooks" element={<RecipeCooks />} />
      <Route path="convert" element={<ConvertRecipe />} />
      <Route path="edit-text" element={<RecipeText mode="edit" />} />
      <Route path="export" element={<RecipeText mode="export" />} />
    </Route>
    <Route path="/imports/:id?" element={<Imports />} />
    <Route path="/images/:id?" element={<Pictures />} />
    <Route path="/meals" element={<Meals />} />
    {/* One element, so that going from the list to a meal keeps what it says. */}
    <Route path="/meals/saved" element={<SavedMeals />} />
    <Route path="/meals/:id" element={<SavedMeals />} />
    <Route path="/meals/:id/cooks" element={<MealCooks />} />
    <Route path="/shopping" element={<Shopping />} />
    <Route path="/shopping/:id" element={<Navigate to="/shopping" replace />} />
    <Route path="/stock" element={<Stock />} />
    <Route path="/cooking/:id?" element={<Cooking />} />
    <Route path="/cooking/:id/finish" element={<Finish />} />
    <Route path="/foods" element={<Foods />} />
    <Route path="/foods/:id" element={<Food />} />
    <Route path="/settings" element={<Settings />} />
    <Route path="/account" element={<Navigate to="/settings" replace />} />
    <Route path="/preferences" element={<WhatItLearned />} />
    <Route path="/evaluations" element={<Evaluations />} />
    <Route path="/evaluations/compare" element={<CompareModels />} />
    <Route path="/evaluations/export" element={<ExportCases />} />
    <Route path="/evaluations/import" element={<ImportCases />} />
    <Route path="/evaluations/training" element={<TrainingExamples />} />
    <Route path="/evaluations/challenges" element={<ChallengeCases />} />
    <Route path="*" element={<NotFound />} />
  </Routes>
);
