# Pages

Each page of the app has an address and a file here. [Pages.tsx](Pages.tsx) is the table of both. [App.tsx](../App.tsx) shows one person at a time and remounts everything when that person changes. [main.tsx](../main.tsx) only mounts it.

## Add a page

1. Write `<Name>.tsx` here and add its route to [Pages.tsx](Pages.tsx). An address holds the ID of a record, never what a cook wrote.
2. Build it like [Shopping.tsx](Shopping.tsx): `usePageTitle()`, `useDeviceTheme()`, `<main data-ui>`, a `Band`, then the [parts](../parts/AGENTS.md).
3. Read with [useLoad](useLoad.ts) and show each of its states: `loading`, `missing` (render [NotFound](NotFound.tsx)), `failed` and `ready`. It also tries again after a lost connection.
4. Write with [usePanelRequest](../usePanelRequest.ts) and show the state on the control, such as `busy="Saving…"`. Never lock the page.
5. Open another page with a `Link`, `useLinkTo()` for a `CardLink`, or `useGo()` after something was done. `useGo()` does nothing once the cook has left, so a late reply moves no one. ESLint refuses `useNavigate`.
6. Test its states in [pages.test.tsx](../pages.test.tsx) and its journey with `place(page, "Meals")` or `openLibrary(page)` from [fixtures.ts](../../../platform-e2e/fixtures.ts). Add its address to the list in [u03a.spec.ts](../../../platform-e2e/u03a.spec.ts).

A page with several parts keeps them in a folder beside `pages`, as [Foods.tsx](Foods.tsx) and [Food.tsx](Food.tsx) do with [foods](../foods).

A page about one record is the component for one ID, with `key={id}` around it, as in [Food.tsx](Food.tsx). A late reply for one record then never shows on another.

A page inside another one, such as the editor of a recipe, uses `useInside()`: `enter()` opens it and `leave()` goes back, so Back never opens a page that is done.

A panel that opens records of its own, such as [Imports.tsx](Imports.tsx), takes `key` and `open` from `useOwnPanel()`. It then starts anew when Back leads to another record, so a late reply finds nobody.

## Finish an old screen

An old screen sits in [Old](Old.tsx). It keeps its look and stays light, and so does the menu above it.

1. Replace `Old` with `<main data-ui>` and a `Band`. An `h1` in the old panel goes, because the `Band` has the title.
2. Put each panel that is not new yet in `<div data-old>`. It stays light on a dark page. [ShoppingList.tsx](ShoppingList.tsx) does this.
3. Call `useDeviceTheme()` once nothing outside `data-old` uses an old sheet. Then the page and the menu follow the device.
4. A component that old screens share, such as the food picker, can be made of parts too. Put `data-ui` on its outermost element. It then looks the same everywhere.
5. Remove the old sheet, as in [the parts guide](../parts/AGENTS.md#a-new-or-finished-screen).

## What is shared

| Need | Where |
| --- | --- |
| The menu, “Resume cooking”, a lost connection, messages | [Frame.tsx](Frame.tsx), around every page. A fault in one page stays inside [PageFault](PageFault.tsx) |
| Something that outlives a page | [visit.tsx](visit.tsx) · gone once the person changes. Unsaved work goes in a [draft](../useRecoverableDraft.ts) instead |
| The open recipe | `useRecipe()` from [Recipe.tsx](Recipe.tsx), which reads it once for its pages |
| A recipe that was just saved | `useVisit().saved`, so its page need not read it again |
| Kitchen view and a steady page | [useReading.tsx](useReading.tsx) |
| The recipe editor and its draft | [RecipeDraft.tsx](RecipeDraft.tsx) |

- **Drafts** · A page closes its draft when it goes, and the copy in this tab stays. The next visit sends an unanswered save again with the same key.
- **Bottom of a phone** · Anything else that sticks there goes in the `data-stays` box of [Frame.tsx](Frame.tsx). The page then leaves room for it.
- **A save that ends after its page was left** · A page inside a recipe needs nothing: [Recipe.tsx](Recipe.tsx) reads the recipe again. A panel that keeps content sends the revision that came with that content, as [RecipeText.tsx](RecipeText.tsx) does, and never the one of the recipe on screen. Provide `LateSaveContext` for any other record that several pages share.
- **The server** · It answers every address outside `/api` and `/assets` with the app, so a wrong address shows [NotFound](NotFound.tsx).
