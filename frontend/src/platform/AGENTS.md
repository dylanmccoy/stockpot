# frontend/src/platform

Use the assigned [roadmap row](../../../docs/platform/tickets/README.md), its handoff and the [platform contracts](../../../docs/platform/README.md#shared-requirements-for-every-ticket). The parent app’s v1 file map and phase rules apply only to v1.

Open `/platform.html`. [main.tsx](main.tsx) mounts `App`, owns the session, recipe list and editor, and connects panels. [api.ts](api.ts) supplies the session token and `/api` prefix, and drops responses that arrive after the session changes. Use [platform.css](platform.css) for this entry point.

## Find a change

Test links open colocated Vitest files followed by signed-in journeys from `frontend/platform-e2e/`.

| Requirement | Components and helpers | Tests |
| --- | --- | --- |
| [Sign-in, editing and recovery](../../../docs/platform/spec.md#capture-and-edit) | [`main`](main.tsx), [`draftStorage.ts`](draftStorage.ts), [`draftMerge.ts`](draftMerge.ts) | [App](App.test.tsx), [draftMerge](draftMerge.test.ts) · [p01](../../platform-e2e/p01.spec.ts), [p29-recovery](../../platform-e2e/p29-recovery.spec.ts), [isolation](../../platform-e2e/isolation.spec.ts) |
| [Archive, restore and fork](../../../docs/platform/spec.md#archive-and-restore) | [`HistoryPanel`](HistoryPanel.tsx) | [HistoryPanel](HistoryPanel.test.tsx) · [p06](../../platform-e2e/p06.spec.ts) |
| [Import and selection](../../../docs/platform/import.md#from-noisy-html-to-a-draft) | [`ImportWorkspace`](ImportWorkspace.tsx) | [ImportWorkspace](ImportWorkspace.test.tsx) · [p02](../../platform-e2e/p02.spec.ts), [p03](../../platform-e2e/p03.spec.ts), [p04](../../platform-e2e/p04.spec.ts), [p29-import-recovery](../../platform-e2e/p29-import-recovery.spec.ts) |
| [Food choice for one line](../../../docs/platform/tickets/P22A2.md#panel) | [`FoodResolutionPanel`](FoodResolutionPanel.tsx) | [FoodResolutionPanel](FoodResolutionPanel.test.tsx) · [p22a2](../../platform-e2e/p22a2.spec.ts) |
| [Image review and transcription](../../../docs/platform/tickets/E03B1.md#ready-check) | [`ImageReview`](ImageReview.tsx), [`imageFile.ts`](imageFile.ts) | [ImageReview](ImageReview.test.tsx), [imageFile](imageFile.test.ts) · [e03b1](../../platform-e2e/e03b1.spec.ts) |
| [Refresh from source](../../../docs/platform/tickets/P07.md) | [`RefreshPanel`](RefreshPanel.tsx) | [RefreshPanel](RefreshPanel.test.tsx) · [p07](../../platform-e2e/p07.spec.ts) |
| [Local checks](../../../docs/platform/import.md#inference-seam) | [`LocalCheckPanel`](LocalCheckPanel.tsx) | [LocalCheckPanel](LocalCheckPanel.test.tsx) · [p20](../../platform-e2e/p20.spec.ts) |
| [YAML and JSON](../../../docs/platform/measurements.md#interchange-v1) | [`InterchangePanel`](InterchangePanel.tsx) | [InterchangePanel](InterchangePanel.test.tsx) · [p08](../../platform-e2e/p08.spec.ts) |
| [Ingredients, scaling and sums](../../../docs/platform/measurements.md#calculation-rules) | [`IngredientReview`](IngredientReview.tsx), [`MeasurementPanel`](MeasurementPanel.tsx), [`measurementApi.ts`](measurementApi.ts), [`QuickQuantity`](QuickQuantity.tsx) | [IngredientReview](IngredientReview.test.tsx), [MeasurementPanel](MeasurementPanel.test.tsx), [IngredientSum](IngredientSum.test.tsx), [P29Interactions](P29Interactions.test.tsx) · [p10](../../platform-e2e/p10.spec.ts), [p11](../../platform-e2e/p11.spec.ts), [p29](../../platform-e2e/p29.spec.ts) |
| [Catalog and evidence](../../../docs/platform/spec.md#household-catalog) | [`Catalog`](Catalog.tsx), [`MeasurementEvidencePanel`](MeasurementEvidencePanel.tsx) | [Catalog](Catalog.test.tsx), [CatalogEvidence](CatalogEvidence.test.tsx), [MeasurementEvidencePanel](MeasurementEvidencePanel.test.tsx) · [p12](../../platform-e2e/p12.spec.ts), [p14](../../platform-e2e/p14.spec.ts) |
| [Stock and purchases](../../../docs/platform/spec.md#tracking-and-purchases) | [`StockPanel`](StockPanel.tsx), [`GroceryDraftPanel`](GroceryDraftPanel.tsx) | [StockPanel](StockPanel.test.tsx), [GroceryDraftPanel](GroceryDraftPanel.test.tsx) · [p16](../../platform-e2e/p16.spec.ts), [p17](../../platform-e2e/p17.spec.ts), [p18](../../platform-e2e/p18.spec.ts) |
| [Single-recipe plan and recording](../../../.scratch/engineering-recipes-and-meals/spec.md#cooking-and-scheduling) | [`CookPlanPanel`](CookPlanPanel.tsx), [`CookReviewPanel`](CookReviewPanel.tsx) | [CookPlanPanel](CookPlanPanel.test.tsx), [CookReviewPanel](CookReviewPanel.test.tsx) · [p15](../../platform-e2e/p15.spec.ts), [p19](../../platform-e2e/p19.spec.ts) |
| [Engineering graph](../../../docs/platform/engineering.md#active-behavior) | [`EngineeringEditor`](EngineeringEditor.tsx) | [EngineeringEditor](EngineeringEditor.test.tsx) · [e01](../../platform-e2e/e01.spec.ts) |
| [Recipe format and engineering table](../../../docs/platform/tickets/E02A1.md#acceptance) | [`RecipeFormat`](RecipeFormat.tsx), [`EngineeringTable`](EngineeringTable.tsx), [`diagram`](diagram.ts) | [RecipeFormat](RecipeFormat.test.tsx), [EngineeringTable](EngineeringTable.test.tsx), [diagram](diagram.test.ts) · [e02a1](../../platform-e2e/e02a1.spec.ts) |
| [Trace and layouts](../../../docs/platform/tickets/E02A2.md#acceptance) | [`RecipeFormat`](RecipeFormat.tsx), [`EngineeringTable`](EngineeringTable.tsx), [`VerticalStages`](VerticalStages.tsx), [`diagram`](diagram.ts) | [VerticalStages](VerticalStages.test.tsx), [EngineeringTable](EngineeringTable.test.tsx), [diagram](diagram.test.ts) · [e02a2](../../platform-e2e/e02a2.spec.ts) |
| [Kitchen view and screen wake](../../../docs/platform/tickets/E02A3.md#acceptance) | [`KitchenControls`](KitchenControls.tsx), [`useKitchenSettings`](useKitchenSettings.ts), [`useWakeLock`](useWakeLock.ts), [`main`](main.tsx) | [KitchenControls](KitchenControls.test.tsx), [App](App.test.tsx) · [e02a3](../../platform-e2e/e02a3.spec.ts) |
| [Conversion review](../../../docs/platform/engineering.md#active-behavior) | [`ConversionReview`](ConversionReview.tsx), [`EngineeringEditor`](EngineeringEditor.tsx) | [ConversionReview](ConversionReview.test.tsx) · [e03a1](../../platform-e2e/e03a1.spec.ts) |
| [Manual prompt exchange and correction transfer](../../../docs/platform/tickets/E03A2.md#acceptance) | [`PromptExchangePanel`](PromptExchangePanel.tsx), [`ConversionTransfer`](ConversionTransfer.tsx), [`conversionText.ts`](conversionText.ts), [`useGuardedRequest.ts`](useGuardedRequest.ts) | [PromptExchangePanel](PromptExchangePanel.test.tsx), [ConversionReview](ConversionReview.test.tsx), [App](App.test.tsx) · [e03a2](../../platform-e2e/e03a2.spec.ts) |
| [Recipe outputs and linked recipes](../../../docs/platform/tickets/E04A1.md) | [`ComponentLinks`](ComponentLinks.tsx) | [ComponentLinks](ComponentLinks.test.tsx) · [e04a1](../../platform-e2e/e04a1.spec.ts) |
| [Group promotion](../../../docs/platform/tickets/E04A2.md) | [`PromoteGroup`](PromoteGroup.tsx) | [PromoteGroup](PromoteGroup.test.tsx) · [e04a2](../../platform-e2e/e04a2.spec.ts) |
| [Linked batches in a plan](../../../docs/platform/tickets/E04B.md) | [`PlanBatches`](PlanBatches.tsx), [`CookPlanPanel`](CookPlanPanel.tsx) | [CookPlanPanel](CookPlanPanel.test.tsx), [ComponentLinks](ComponentLinks.test.tsx) · [e04b](../../platform-e2e/e04b.spec.ts) |
| [Evaluation runs](../../../docs/platform/tickets/P23A1.md#acceptance) | [`EvaluationPanel`](EvaluationPanel.tsx) | [EvaluationPanel](EvaluationPanel.test.tsx) · [p23a1](../../platform-e2e/p23a1.spec.ts) |
| [Preferences and interaction](../../../docs/platform/spec.md#learning-without-maintenance) | [`PreferencesPanel`](PreferencesPanel.tsx), [`QuickQuantity`](QuickQuantity.tsx) | [PreferencesPanel](PreferencesPanel.test.tsx), [P29Interactions](P29Interactions.test.tsx) · [p25](../../platform-e2e/p25.spec.ts), [p26](../../platform-e2e/p26.spec.ts), [p29](../../platform-e2e/p29.spec.ts) |

## Boundaries

- Keep operation IDs for identical retries. Call the API through `request`, `requestImage` or `sessionFetch` in [api.ts](api.ts), which guard late responses by session. Guard them by revision and request yourself, or with [useGuardedRequest](useGuardedRequest.ts). Retain edits on conflict. Clear private drafts on sign-out. Tab storage can be unavailable.
- Use stable occurrence IDs for links and reordering. Server responses own quantities, authorization and persisted effects. Keep reading, editing, starting a cook and recording stock changes separate.
- [P07B](../../../docs/platform/tickets/P07B.md) owns the missing comparison, limits and notes UI. New panel names in tickets describe future work.
- [Platform Playwright](../../playwright.platform.config.ts) boots a disposable API and Vite. Use [apiUrl](../../platform-e2e/api-url.ts) for direct calls. The default v1 browser suite targets a different app.

## Verify

From `frontend/` run `npm run test:run -- src/platform/EngineeringEditor.test.tsx` and `npx playwright test --config playwright.platform.config.ts platform-e2e/e01.spec.ts --workers=1` with the matching files. Check the platform build separately with `npx vite build --config vite.platform.config.ts`.

[Implementation rules](../../../docs/platform/implementation.md#ticket-conventions) · [Isolated fixtures](../../../docs/platform/testing.md#fixture-rules) · [Required suites and evidence](../../../docs/platform/testing.md#finish-the-ticket)
