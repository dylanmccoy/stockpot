# Remaining order

Two feature tickets, eight household tickets and 45 [release design](../release-design.md) tickets come before the five release checks. The [roadmap](README.md) defines prerequisites and says what is ready. The [implementer guide](../implementation-audit.md) says how hard each ticket is.

| Stage | Order | Done when |
| --- | --- | --- |
| Feature | [P13B2](P13B2.md) → [P23A3](P23A3.md) | Both have merged |
| Household use | [H01](H01.md), [H05](H05.md), [H06](H06.md) and [H07](H07.md) → [H02](H02.md) → [H03](H03.md). H02 also waits for P13B2 and P23A3. [H08](H08.md) and [H09](H09.md) follow H07 at any time | R01B1 can pin the candidate |
| Release design | [Nine waves](../release-design.md#order). [B01](B01.md) and [B12](B12.md) come before H02, and nothing else there holds it up | [U18](U18.md) has walked the whole journey |
| Developer tools | [T04](T04.md), [T05](T05.md), [T01](T01.md) and [T02](T02.md) at any time. [T06](T06.md) after [B12](B12.md), [T03](T03.md) after [U14](U14.md). [T08](T08.md) and [T09](T09.md) at any time and [T07](T07.md) after [U21](U21.md), all beside [U18](U18.md). [T10](T10.md) now | R01B1 waits for T10 and for no other. Merge before R01B1 pins the candidate or after R01D |
| Release | [R01B1](R01B1.md) → [R01B2](R01B2.md) → [R01C1](R01C1.md) → [R01C2](R01C2.md) → [R01D](R01D.md), with one candidate and one report | R01D gives its verdict |
| After the release checks | [B16](B16.md) → [U23](U23.md) → [U24](U24.md) → [U25](U25.md). [U26](U26.md), [B18](B18.md), [U27](U27.md) and [H10](H10.md) → [H11](H11.md) and [H12](H12.md) beside them | Neither R01D nor the switch waits for them |
| From using the app | [U39](U39.md), [E12](E12.md) → [U41](U41.md), [U48](U48.md), [E10](E10.md) → [E11](E11.md), [U42](U42.md) → [U43](U43.md), [B21](B21.md), [U44](U44.md), [U38](U38.md), [U28](U28.md), [U32](U32.md), [U30](U30.md), [U40](U40.md), [U33](U33.md), [U35](U35.md), [U36](U36.md), [B19](B19.md) → [B20](B20.md) → [B22](B22.md), [B23](B23.md), [U45](U45.md), [U47](U47.md), [U46](U46.md), [U29](U29.md), [U31](U31.md), [U34](U34.md), [U37](U37.md), [H15](H15.md) → [H14](H14.md) | All have merged. The household gets them with its next update |
| Conditional | [P24](P24.md), [P27A](P27A.md) → [P27B](P27B.md), [P30](P30.md), [P31A](P31A.md) → [P31B](P31B.md), [H04](H04.md), [H13](H13.md) | Each [trigger](README.md#deferred-within-this-backlog) is checked by itself |

Fetch `origin/main` before each ticket. Use one worktree and one pair of free API and web ports per ticket.

## Avoid conflicts

- **Every Ready check.** Compare the files each open ticket will edit. Keep edits to route, panel and CSS registration small. Coordinate changes to the same table.
- **After merging both sides**, build a fresh combined fixture. Check a restart with data and a staged restore.
- **Tracking.** Use one linked nested session, worktree and PR per ticket. Keep its reviews and fixes there. Keep both branches’ entries in the decisions register.
- **Screens.** Two tickets that edit `RecipePage.tsx` or the theme do not run at the same time. [U05A](U05A.md) splits the first so that later tickets can. Each page has [its own file](../../../frontend/src/platform/pages/AGENTS.md), and only the lines of the route table are shared.
- **From using the app.** These edit the same files, so run each group one after another: U32, U33 and U39 (`RecipePage.tsx` and what stands on it, U44 too) · U38 and U39 (`CookPanel.tsx`) · U30 and U38 (`Finish.tsx`) · U28 and U29 (`Toast.tsx`) · U28, U31 and H14 (`platform.html`, the start of the app) · U32 and U36 (Change what I use) · U37 and U40 (the sheet of an ingredient) · E10, E11, E12 and U41 (`conversion.py` and the amounts of a diagram) · U38, U42 and U43 (starting and showing a cook) · U45 and U46 (Stock) · U47 and U35 (`Field.tsx`, the box on Recipes) · B19, B20, B22 and B23 (the ingredient rules and their examples) · B19, B20 and H15 only if H15 logs in `ingredient_backup.py`.
- **Accounts.** H01 edits `main.py`, `main.tsx` and every reader of the sign-in token. H02 freezes the stored tables, so finish every other table change first.

## Finish together

Check all [R01B1 prerequisites](R01B1.md) on the same candidate. Run the five release tickets in order against that candidate and keep one release report.

R01D needs a fresh session that built none of the candidate and gathered none of its evidence. Collect affected evidence again if candidate code changes. Nothing is deployed.

Keep the [deferred tickets](README.md#deferred-within-this-backlog) after R01D. Skip an unmet trigger without blocking the others. Rerun affected release checks for any that ship before household use.
