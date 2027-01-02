# The menu bar moved to the middle of the screen

Type: bug
Status: needs-info
Blocked by: an answer from Dylan
Parent: [friction log](01-record-real-use-friction.md#answer)

**What Dylan wrote** · “the menu bar moved up to the middle while scrolling” (iPhone, 2027-01-02)

## Questions for Dylan

1. Was the keyboard open, or had it just closed?
2. Safari or the icon on the Home Screen?
3. Which page?
4. Did it go back by itself, or only after a reload?

A screenshot answers most of these.

## What is known

Read in the code at `a3e231da`. Nothing was reproduced.

- The menu is `sticky` at the bottom of a frame that holds the whole page. That frame is never shorter than the page.
- The same thing happened once on recipe pages and was repaired there ([U03A-G2](../../../docs/platform/followups.md)). `steadyPage.ts` holds the height of recipe and cook pages.

| Possible cause | Fits “the middle”? | Can be tested without a phone? |
| --- | --- | --- |
| The keyboard is open. iOS then shows less of the page, and the menu can stand right above the keyboard | Best | No |
| iOS 26 leaves bars at the wrong place after the keyboard closes ([WebKit 297779](https://bugs.webkit.org/show_bug.cgi?id=297779)) | Partly. Reports speak of few pixels | No |
| Recipes, Stock, Shopping or Meals gets shorter while scrolled down. These pages are not held | For a moment | Yes, in WebKit |
| The cook bar and the menu together are very high | Only while cooking | Yes |

`position: fixed` would not help with the first two.

## Then

- **Keyboard** · A ticket that hides the links of the menu while the keyboard is open. Timers and Save stay.
- **A page that gets shorter** · A ticket that holds these pages like the recipe page, with the test of `f02g3.spec.ts` for each.
