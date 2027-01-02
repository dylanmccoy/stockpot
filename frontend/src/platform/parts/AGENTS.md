# Theme and parts

Every new screen is made of these parts. To see them all, run `npx vite --config vite.platform.config.ts` in `frontend/` and open `/parts.html`. `?page=recipes`, `?page=recipe` and `?page=photo` show whole screens. `?page=words` shows every word a dish is drawn from, and `?page=many` draws 300 dishes to time them. `?page=named&dish=soup+red+cream+herbs` draws the dishes you name. The household's app does not have that page.

## A new or finished screen

1. Call `useDeviceTheme()` from [useDeviceTheme.ts](useDeviceTheme.ts) in the screen. Only then does it follow a dark device.
2. Render `<Toaster />` once, near the root. `say(words, undo)` works from anywhere. `say(words, undefined, true)` stays until it is closed.
3. Put `data-ui` on the outermost element. Inside it, plain elements lose the browser's look. Each part brings its own.
4. Give it no `.css` file. The sheets that are left are for paper, kitchen view and what those share with the screens.
5. Test it with [looks.ts](../../../platform-e2e/looks.ts): `expectReadable`, `expectTouchable` and `expectNoSideways`.

## Theme

[theme.css](theme.css) holds every color, font, size, radius, shadow and motion time. Tailwind's own theme and its reset are off.

- **Classes** · A name from the theme becomes a class: `--color-quiet` gives `text-quiet` and `bg-quiet`. A class that the theme does not know gives no style. A test refuses it in this folder and in [parts-page](../parts-page).
- **Light and dark** · Each color holds both, as `light-dark(light, dark)`. You need no `dark:`. The colors of a drawn dish (`--color-dish-*`) have one value, because a dish looks the same on a dark page. Only the pan's rim has two. Paper (`--color-paper*`) has no dark side.
- **Accent on the band** · Small text uses `text-accent-strong`. `text-accent` has only 4.37:1 there.
- **Quieter words** · `text-quiet` is too faint on the eight recipe colors of `Card`. Use the plain ink there.
- **Boundaries** · In dark the page, a card and the band are close. Use `border-line` or a shadow where the boundary matters.
- **Motion** · Write `motion-safe:` before anything that moves. The test refuses it without.
- **Phone and desktop** · `md:` starts at 44rem.

**The edges of an iPhone** · `--spacing-edge-top`, `-right`, `-bottom` and `-left` are what the clock, the line at the bottom and the sides of a turned phone need, and 0 elsewhere. So `pt-edge-top` and `top-edge-top` are classes.

- Inside [Frame](../pages/Frame.tsx) a page needs none of them, except a bar that sticks to the top: it takes `top-edge-top`. The frame has the sides, the clock and the bottom.
- What stands at the bottom, also in `Below`, takes `bleeds-` with the name of its background, such as `bg-notice bleeds-notice`. Its color then goes on to the edge.
- A sheet, a question, a menu and a message bring their own room. Never add to it.
- A test has no insets of its own. [u28.spec.ts](../../../platform-e2e/u28.spec.ts) sets the four variables with `hold`, also in WebKit. Only Chromium can set real ones.

**Layers** · `theme`, `shared`, `parts`, `utilities`. A later one wins, whatever the selector. The [build](../../../vite.platform.config.ts) puts every sheet directly in `src/platform/` in `shared`. Its `!important` still wins.

**Small touches** · Each is short, takes no press and does nothing for less motion. What a mouse does is only for a device that has one, because an iPhone keeps a tapped thing in `:hover`.

| Touch | How |
| --- | --- |
| A button shrinks under a press | `presses` with `motion-safe:transition` on every `<button>`. A test refuses one without. If it takes the presses of a whole card or row, put `presses-inside` on what is in it |
| A card that opens something rises | `opens` on a [Card](Card.tsx) that fills an `<li>` |
| A dish turns | `turns` on the [DishDrawing](../dish/DishDrawing.tsx), `data-turns` on what the mouse is on |
| A pot simmers, or pops its lid once | [Pot](../dish/Pot.tsx), beside words that say the same |

A page that moves under a late reply is measured as if nothing moved, by `restingTop` in [steadyPage.ts](../steadyPage.ts).

## Parts

`className` on a part is for its place only: margin, width or grid. For another look add a variant to the part. `Card` has no padding, so its `className` also sets padding and the layout inside.

| Need | Part |
| --- | --- |
| A press | [Button](Button.tsx) · `look` is `main`, `plain`, `empty` for a place to fill, `turn`, `bare`, `danger`, `bar`, `inline` or `link`. `busy="Saving…"` while it works. `size` is `field` beside a box and `big` for the one press of a page. A link takes `buttonLook()` |
| A text, several lines, an exact amount, a list | [Input, TextArea, AmountInput, Select](Field.tsx) · Each needs a `label`. `error` says what is wrong. `look="line"` for a line of a recipe, and `"code"` for YAML and JSON |
| One of a few answers | [Radio](Radio.tsx) · Inside a `<fieldset>` with a `<legend>` |
| On or off | [Checkbox](Checkbox.tsx), with `row` for a line of a list, or [Chip](Chip.tsx) in a row of `Chips` to filter |
| A box, a notice, a recipe card | [Card](Card.tsx) · `tone`. With `opens` and a `CardLink`, or a `CardButton` for what opens in place, all of it can be pressed |
| One thing on a page under its own heading, and why it did not work | [Section, Problem](Section.tsx) |
| A word about the thing beside it, such as “Draft” | [Tag](Tag.tsx) · `strong` if it needs a look |
| Something that few need | [More](More.tsx) · One press shows it in place. `off` while it holds nothing |
| Views of one thing | [Tabs, TabList, TabPanel](Tabs.tsx) |
| A question that must be answered | [Dialog](Dialog.tsx) · It replaces `window.confirm`. [Question](../Question.tsx) asks before something breaks or goes, with “Keep it” |
| More about one thing | [Sheet](Dialog.tsx) · From below on a phone, from the side on a desktop. `returnTo` if what opened it can be gone. [closeRequests.ts](closeRequests.ts) closes the newest sheet or question on Back, so make each popup with one of these two. They also keep a pull down from the page behind them, which Safari can load again ([pulls.ts](pulls.ts)). [backEntry.ts](backEntry.ts) has the entry in the history for it, and stands between the router and the history, so nothing else writes to the history |
| Things to do that need no button | [Menu, MenuItem](Menu.tsx) |
| Say what was done, with Undo | [say, Toaster](Toast.tsx) · 10 seconds in view, and longer while a mouse or visible keyboard focus is on one. [messageTime.ts](messageTime.ts) counts it, not the library. Several scroll in the room above what stays at the bottom |
| The top of a page | [Band](Band.tsx) · `titleRef` moves the focus to its title when the pressed button is gone |
| A dish drawn from its words | [DishDrawing](../dish/DishDrawing.tsx) · Its `className` sets the width. Put it on a `Card` with `tone={dishTone(words)}`, and the title beside it |
| The dark bar below, how much there is | [Bar, Level](Bar.tsx) · Always say a level in words too |
| Nothing, not yet, not worked | [Empty, Loading, Failed](States.tsx) |

They follow [shadcn/ui](https://ui.shadcn.com) on [Base UI](https://base-ui.com), which handles focus and keys. The code is ours to change. There is no `tailwind-merge`, because it does not know our names. When two classes set the same thing, the order in the sheet decides, not the order you write them in.
