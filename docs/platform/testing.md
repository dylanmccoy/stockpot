# Test a platform ticket

Use the [implementation map](implementation.md#find-the-existing-path) to find
the closest working example. Pick the rows below that match your change.
One ticket can need several rows. Run focused checks first, then the
[relevant suites](#finish-the-ticket).

## Choose the test

Backend examples follow `backend/tests/test_platform_<lowercase ID>.py`
(e.g. P21B → `test_platform_p21b.py`). UI tests sit beside their components
in `frontend/src/platform`. Signed-in journeys live in `frontend/platform-e2e`.

| Change | Prove | Example |
| --- | --- | --- |
| Parser, quantity or allocation | Exact inputs and expected outputs, boundary, ambiguous and incompatible cases. Check conservation and [measurement examples](measurements.md#required-examples) where relevant. A rule for every amount also gets [generated cases](#generated-cases) | P10, P14, E01 |
| Authenticated resource | Success through the real HTTP boundary, 401 signed out, inaccessible foreign resource, invalid nested ID, unchanged state on failure | [P01](../../backend/tests/test_platform_p01.py) |
| Retried or concurrent write | Same key and payload replay once. Changed payload conflicts. Race two clients on a file-backed DB. Inject failure after an early write and check all affected tables, observations and saved replies | P01, P18, P19 |
| Persistence or references | Fresh install, populated restart and same-schema staged restore. Compare IDs, values, counts and references. Reject incompatible or damaged input before publication. Check archive and purge for new links | [F03](../../backend/tests/test_platform_f03.py), [P05](../../backend/tests/test_platform_p05.py), P06, P26 |
| Queue, acquisition or AI | Controlled HTTP, clock and provider. Cover disabled, malformed, interrupted, cancelled and late results. Preserve edits. Include a [scorer and replay](evaluation.md#scorecard) | P04, [P20](../../backend/tests/test_platform_p20.py), P21B |
| Interaction | Vitest with user actions. Assert visible success, error recovery, stale responses and account switching where applicable | [P29 interactions](../../frontend/src/platform/P29Interactions.test.tsx) |
| Changed user journey | Signed-in Playwright against the isolated API. Check phone, keyboard, reload and the resulting saved state. Inspect sticky layouts, diagrams and multipage print visually when changed | [E01](../../frontend/platform-e2e/e01.spec.ts), [P29](../../frontend/platform-e2e/p29.spec.ts) |

### Fixture rules

- For [S18–S20](acceptance.md#shared-criteria), create an unused file, seed it via public operations and reopen that same file. Restore its backup to a second unused path. An empty replacement cannot prove restart. Reuse the [F02](tickets/F02.md) setup and keep feature assertions in the owning suite. Use current feature definitions and synthetic data, never older database dumps. For a [schema change](implementation.md#schema-changes) also move an older file.

- `platform_app.database.open_database(path)` creates or checks a file without the
  app. `create_platform_backup(path, folder)` then `stage_restore(manifest_path, target)`
  covers recovery. Both check the complete definitions and also take [earlier versions](implementation.md#schema-changes). Compare `platform_db_version` with
  the manifest, never with a literal.
- A temporary failure trigger makes a file incompatible. Drop it before a backup or restart.
- `PLATFORM_TEST_PROVIDER=off` starts the [browser server](../../backend/tests/platform_browser_server.py)
  with no provider or worker.
- The browser server makes a [suggested diagram](tickets/B05.md#for-later-tickets) only for an import with “Suggested” in its title. In the title of any recipe that asks for a diagram, “Branch” gives a doubt, “Shared” a blocker and “Puzzle” no diagram.
- [later_build.py](../../backend/tests/later_build.py) turns a test or a process into a build with a later schema version.
- For a test-only table, `monkeypatch.setattr(database, "FEATURES", (*database.FEATURES, Feature(…)))`.
  See [F03](../../backend/tests/test_platform_f03.py). `populate` there saves one household
  across groceries, cooks, preferences, links, proposals and jobs.

- Use `platform_app.main.create_app(tmp_path / "platform.sqlite", "fixture-code")`
  with FastAPI `TestClient`. Dispose `app.state.engine` on teardown.
  Two registrations create **different households**. For two devices on
  one account, sign in twice. For personal preferences within one household,
  explicitly seed two users with the same household ID.
- Keep fixtures synthetic or permission-cleared. Use the P20 fake queue
  and clock for worker tests. Keep evaluation writes separate from household
  data and sealed families out of development runs.
- The [platform Playwright config](../../frontend/playwright.platform.config.ts)
  starts Vite and a [temporary API](../../backend/tests/platform_browser_server.py)
  with a controlled URL fetcher and fake queue. Use `/platform.html`, a unique
  username and fixture registration code `p01-fixture`. Use a fresh browser
  context per account and [apiUrl](../../frontend/platform-e2e/api-url.ts)
  for direct API calls, signed in with `tabToken` from
  [fixtures.ts](../../frontend/platform-e2e/fixtures.ts). The database lives for the server run across tests.

### Shared platform fixtures

Import only the fixtures you use from [platform_fixtures](../../backend/tests/platform_fixtures.py).
The platform setup is local to each test module. Leave sealed
evaluation data out of it.

```python
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform

def test_reopen_link(platform):
    alice = platform.register("alice")
    second = platform.login("alice")
    bob = platform.register("bob")
    child, parent = fixtures.linked_recipes(alice)
    url = "/api/recipes/" + parent["id"]
    assert fixtures.as_saved(second.get(url).json()) == parent
    assert bob.get(url).status_code == 404
```

- `platform.client()` is signed out. The fixture closes all clients, disposes the
  engine and removes the temporary directory even on failure. For restart, use
  `with fixtures.installation(tmp_path / "platform.sqlite") as instance:` twice.
  The caller owns that file. `restore_backup(source, unused_target)` returns the
  manifest and staged result. Sign in again after recovery.
- `recipe(alice)`, `food(alice)`, `measurement(alice, food)` and `stock(alice)`
  return public responses. Pass a new `operation` for new writes. Stock starts
  from version 0 on a quantity-tracked food, defaulting to 600 g of butter.
- Saving a recipe also replies with `unmatched_food_count`, which opening it does not show.
  `recipe(alice)` leaves it out. For a save of your own, compare `recipe_of(reply)`.
- A saved line gets its food by itself ([B03A](tickets/B03A.md)). For a test that starts from a line
  nobody read, import `unread_lines` and request it, or write a line that no food matches.
- Use `discard_success(send)` before repeating an identical request.
  `race_writes(engine, first, second)` takes two callables using separate clients
  and waits up to ten seconds for both write transactions. The context manager
  `fail_after_write(engine)` aborts the insert of a saved reply and drops its
  trigger on exit. Keep assertions about effects in the [test](../../backend/tests/test_platform_f02.py).
- The app reads [import links](tickets/B04.md#for-later-tickets) in threads of its own. To read one when the test says so, set
  `app.state.import_links.threads.size = 0` and call `app.state.import_links.run_one()`, as in [B04](../../backend/tests/test_platform_b04.py).
  The page comes from `platform_app.import_routes.fetch_public`, which tests replace.
- Import `queue` and `clock` for worker tests. Use `Provider(queue.url)` and
  `clock.advance(seconds)` as in [P20](../../backend/tests/test_platform_p20.py).
  The loopback queue closes at teardown. Routes queue work with the same `clock`, so never set it from
  `time.time()`. A module that starts to queue work joins `QUEUEING` in the fixtures.

In browser tests press Enter with `pressEnter(control)` from
[./keyboard](../../frontend/platform-e2e/keyboard.ts), never `control.press("Enter")`.
A key press does not wait for a disabled button, so it is lost and the test fails later.
ESLint refuses it, and `waitForTimeout`. If a wait is itself under test, disable that line with the reason.

It also refuses `expect(await locator.textContent())` and the like, which read the page once, maybe too early.
Use a check that waits, such as `expect(locator).toHaveText()`, or `expect.poll()` for an exact text.

It refuses a key right after Enter or Space. What that opened may not have the focus yet, so check it first.

After some saves the app goes back by itself, which cancels a `reload` or `goto` that has just begun. The `page` of
[./fixtures](../../frontend/platform-e2e/fixtures.ts) then does it once more. A page of another context does not.

A press waits at most 15 seconds, so a press inside `toPass` is tried again when its button has just gone.

If a page of CI freezes, the failed test has an attachment `frozen-page`. It names the script that keeps the page busy, or says
that the browser itself stalled ([F02-G2](followups.md)). This too is only for the `page` of `./fixtures`.
Chromium starts with `--disable-best-effort-tasks` against such stalls. A test that launches its own browser through `playwright.chromium` gets it too.

After opening a recipe, call `recipeLoaded(page)` from [./loaded](../../frontend/platform-e2e/loaded.ts)
before the first tap or click. The buttons come when the first replies are in, and a slower reply
can still change what the page says.

A new or finished screen checks its looks with [./looks](../../frontend/platform-e2e/looks.ts): `expectReadable(page)` runs axe in light and in dark, `expectTouchable(page)` measures the controls and `expectNoSideways(page)` the width. Open a dialog or a menu first to check that too.

To run one journey at the release sizes, loop over `SCREENS` from
[./fixtures](../../frontend/platform-e2e/fixtures.ts), as in [P06](../../frontend/platform-e2e/p06.spec.ts).
A cooking journey needs a tablet too, so wrap it in `onEachDevice` from the same file, as in [R01C2](../../frontend/platform-e2e/r01c2.spec.ts).
The copies run at the same time, so take unique names from `register` or `randomUUID`, not from the clock.

CI runs each browser test file that a PR adds or changes five times, with the copies at the same time.
Try it first from `frontend/`:

```sh
npx playwright test --config playwright.platform.config.ts --repeat-each 5 platform-e2e/e01.spec.ts
```

In browser tests import `test` from [./fixtures](../../frontend/platform-e2e/fixtures.ts)
and request `{ signedInPage: page }`. To set a phone viewport before registration,
request `{ page }` and call `await register(page)` after resizing. Playwright
closes the context even on failure. On Linux and WSL it sends SIGINT so the API
can stop the worker, close the queue and engine, and remove the temporary database.

A page from `browser.newPage()` or `context.newPage()` needs `keepRequests(page)` from the same file
before a route that can go. Otherwise a request can stay without an answer once the last one is gone.

### Ingredient lines

[ingredient_lines.json](../../backend/tests/fixtures/ingredient_lines.json) holds
everyday lines and what a cook would understand by each. [Its test](../../backend/tests/test_platform_ingredient_lines.py)
follows every line through reading, food choice, plan and grocery draft. A stage may
say that it cannot read a line. It may never show another amount or drop one silently.

- Add a line when you change the parser, food choice, scaling or groceries, and when a
  bug shows a wrong amount. Write what it means before you run it.
- `result` is `read` or `unclear`. When the code learns a line, the test fails until you
  change `unclear` to `read`. Never change `needs` to match the output.
- `measures` lists other measures of the same amount, and `also` other names of the food. Only the [benchmark](../../backend/platform_app/ingredient_benchmark.py) reads them.
- [ingredient_lines_held_out.json](../../backend/tests/fixtures/ingredient_lines_held_out.json) holds lines that no reader was tuned on. Never tune a rule or a check on one. If you must, move it to the first file and add a fresh one.
- For the rules alone and with the [backup](tickets/B13.md), run `uv run python -m platform_app.ingredient_benchmark tests/fixtures/ingredient_lines.json`, and the same for the other file.
- `gap` names a logged defect and the stages that show it. Remove it with the fix.

#### Real ingredient lines

Run this before and after a change to the rules. It compares how they read 75,678 real lines with labels that people and programs gave to each word. [T05](tickets/T05.md) has the details. From `backend/`:

```sh
uv run python -m scripts.measure_ingredient_lines fetch
uv run python -m scripts.measure_ingredient_lines run
uv run python -m scripts.measure_ingredient_lines run --show differs
uv run python -m scripts.measure_ingredient_lines compare <before.json> <after.json> --show differs
```

`fetch` downloads 19 MB once, for all worktrees. `STOCKPOT_LINES` names another folder. `run` takes 10 s and saves a report beside the lines. `--show` also takes `unit`, `number` and the other names that `--help` lists.

| `ingredient-rules-13` ([B19](tickets/B19.md)) | All lines | To work with | Kept apart |
| --- | --- | --- | --- |
| **Same** as the labels | 23,487 (31%) | 18,832 | 4,655 |
| **Unsure**, the product asks for help | 23,199 (31%) | 18,613 | 4,586 |
| **Differs** from the labels | 3,289 (4%) | 2,661 | 628 |
| **Not compared**, several foods or amounts | 25,703 (34%) | 20,607 | 5,096 |
| Lines | 75,678 | 60,713 | 14,965 |

Of the lines that differ, 2,463 only keep more words in the food than the labels do, such as “peeled”. The unit differs in 422, the number in 97. With `ingredient-rules-9`, 21,358 lines were the same and 5,404 differed.

- **A difference is not an error** · The labels mark words, not which amount belongs to which food, and they have mistakes. Read the lines before you change a rule.
- **One line in five is kept apart** · Never tune a rule on one. If the rules get better on the others only, they learned those lines and not the language. `--show` leaves them out.
- **It does not see everything** · It compares no preparation, size, “about” or “optional”, and no line with several foods or amounts. [Our own lines](#ingredient-lines) check several foods and amounts.
- **Never score the [backup](tickets/B13.md) on them** · Its library was trained on these lines.
- **Keep the lines out of Git, tests, pull requests and messages** · They belong to recipe sites. Without `--show`, only numbers and line IDs print. For an example, write a line of your own.

### Generated cases

[Hypothesis](https://hypothesis.readthedocs.io) tries a rule on 200 cases and reduces a failure to the smallest one. Copy a property from [T02](../../backend/tests/test_platform_t02.py), or the flour balance in [exact amounts](../../backend/tests/test_platform_exact_amounts.py) for actions in a row.

- **Use it** when one sentence is true for every input, such as “scaling twice is scaling once”. Use plain examples when each input has an answer of its own, and a loop when all inputs fit in one, because 200 cases miss some of a long list.
- **Check it** · Break the rule in the code on purpose and see the property fail. Then restore the code.
- **Same cases every time** · [conftest.py](../../backend/tests/conftest.py) sets that up, so a failure in CI repeats on your machine. Editing a property gives it other cases. A new version of Hypothesis may too, so its version is pinned.
- **Search by hand** after you change the code under a rule. This tries 5,000 new cases of each property on every run. Name the file, because a property with a count of its own, such as the flour balance, keeps it.

  ```sh
  uv run pytest tests/test_platform_t02.py --hypothesis-profile=explore
  ```

- **When a case fails** · Write the case after `Failing test case` as an ordinary test with a name and the right answer, beside the property. Do it before the fix, because later cases may never hit it again. For an ingredient line, use the [everyday lines](#ingredient-lines) instead if every stage should follow it.
- **When you cannot fix it now** · Log a gap with that case. Mark the test `xfail(strict=True)` with the gap's ID and keep the case out of the property with `assume`. Once it is fixed the marked test fails, which says to take both away.

### Reference weights

[reference_weights.json](../../backend/platform_app/reference_weights.json) says what a cup, a spoon or a piece of a common food weighs. The figures come from USDA. The app and the tests read this one file.

- **In the app** · [typical_weights](../../backend/platform_app/typical_weights.py) owns it and reads the rows by cup, spoon and fl oz. They are its [last choice, as an estimate](measurements.md#typical-weights).
- **In the tests** · [T06](../../backend/tests/test_platform_t06.py) checks every row and conversions with real numbers. [B18](../../backend/tests/test_platform_b18.py) checks what the app does with them.

- The weights are typical, not exact. A cup of flour is 120 g in many recipes, and here 125 g. Save one as `estimated`, never as `exact`.
- A changed row changes what a cook takes from stock. A weight in the recipe or one that the household measured always wins.
- A test that converts with the table's own `context` gets a `conflict` when a recipe states another weight.
- Each weight is of the part that people eat, so a banana counts without its peel.

To add a food, run these from `backend/`:

1. `uv run python -m scripts.reference_weights fetch` downloads the USDA file once, for all worktrees. `STOCKPOT_USDA` names another folder.
2. `uv run python -m scripts.reference_weights suggest leek` lists the USDA foods with a similar name. Without a food it lists some for every starter food. It decides nothing.
3. Choose one by hand. Its state and preparation must be the same as ours. Leave a doubtful one out.
4. Add a row. Copy the USDA number, name, amount and measure exactly. `grams` is the USDA weight divided by its amount.
   - `state` is empty for raw or as bought, or `cooked`.
   - `preparation` is what happens before measuring, as a verb such as `chop`.
   - `unit` is `unit` for a piece. Take the medium size, or the only one. An egg is large, as in recipes.
5. `uv run python -m scripts.reference_weights check` compares every row with the file. Then run `uv run pytest tests/test_platform_t06.py`. For a new preparation, add its USDA word to the test.

**One weight per kind** · A food has at most one weight for each state, preparation and kind of measure. Cup, spoon and fluid ounce are one kind, a piece is another, and so is each named unit such as clove. USDA rounds a cup and a spoon differently, and two weights that disagree give a `conflict`. Take the largest measure, because rounding changes it least.

### Worked check for a lost response

In P01, save a recipe at revision A. Submit an edit with key K and
`base_revision=A`. Discard the successful response. Resend the identical
request. Both responses must identify revision B. Reopen the recipe and
count one new revision and one save observation. A fresh key with stale
base A must return 409 and leave B intact. See
`test_identity_reorder_edit_conflict_and_retry` for the executable example.

## Run focused checks

Use one environment with `uv`, Node and npm on PATH. For a fresh worktree,
run `uv sync --frozen` in `backend/` and `npm ci` in `frontend/`.
Install Chromium if missing with `npx playwright install chromium` in
`frontend/`. On Linux, `npx playwright install-deps
chromium` adds missing system libraries.

From **backend/**, substitute the test for your change. The last example
replays recorded source selections offline. Inspect the per-case IDs and
metrics as well as the outcome counts.

```sh
uv run pytest tests/test_platform_p01.py::test_identity_reorder_edit_conflict_and_retry
uv run pytest tests/test_platform_p01.py tests/test_platform_p05.py
uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json
```

From **frontend/**, substitute the component and signed-in journey.

```sh
npm run test:run -- src/platform/EngineeringEditor.test.tsx
npx playwright test --config playwright.platform.config.ts platform-e2e/e01.spec.ts --workers=1
```

Use API/web 8019/5179 in A and 8029/5189 in B. For B or if occupied, set
`PLATFORM_TEST_API_PORT` and `PLATFORM_TEST_WEB_PORT` to two free ports
in the Playwright environment. Leave `PLATFORM_TEST_API_COMMAND` unset for
the default fixture. The harness refuses to reuse a running server.

For the concurrent check run one command per worktree from `frontend/`.
If either port is busy, replace **both** values for that run. Use distinct pairs.

```sh
# A
PLATFORM_TEST_API_PORT=8019 PLATFORM_TEST_WEB_PORT=5179 npx playwright test --config playwright.platform.config.ts platform-e2e/p01.spec.ts platform-e2e/p06.spec.ts --workers=1
# B
PLATFORM_TEST_API_PORT=8029 PLATFORM_TEST_WEB_PORT=5189 npx playwright test --config playwright.platform.config.ts platform-e2e/p01.spec.ts platform-e2e/p06.spec.ts --workers=1
```

While both APIs are live, register a unique synthetic account on each. Verify
`POST /api/login` with its credentials and `GET /api/recipes` with its bearer
token both return 200 on its own API and 401 on the other. P01 registers via
the web proxy and edits through `apiUrl`, checking that both reach the same API.

### In WebKit

WebKit is the engine of Safari, and the household uses only iPhones. CI has no
WebKit, so run its tests [by hand](followups.md#decisions) (U22-D4):

- before each release
- for a ticket that changes the frame, sheets or scrolling.

From `frontend/`, once and then each time:

```sh
npx playwright install --with-deps webkit
npm run test:e2e:webkit
```

- The command runs the tests by touch and `u22.spec.ts`. For other files run
  `npx playwright test --config playwright.webkit.config.ts platform-e2e/u07.spec.ts`.
- For the whole suite run `npx playwright test --config playwright.webkit.config.ts --shard=1/2 --output test-results/webkit-1`
  and the same with 2, side by side with [ports](#run-focused-checks) of their own. Each took about half an hour.
  Every test has passed there. Before you call a failure new, look at the open [gaps](followups.md#bugs-and-gaps).
- One worker per run is the limit. With four, the processes of WebKit died. Give each run 4 GB of free memory.
- `--with-deps` needs root. `PLATFORM_TEST_WEBKIT` names the program of another build.
- The [config](../../frontend/playwright.webkit.config.ts) takes away what an iPhone may lack,
  and names the tests that Playwright cannot run there.
- `r01dg4.spec.ts` listens to the real sound, so WebKit needs a place to play it. Without an audio
  device set `GST_PLUGIN_PATH_1_0` to a folder with `libgstcoreelements.so`, which has a silent one.
- Where Playwright cannot do a thing in WebKit, leave out that step and not the test. `inWebKit(page)` of
  [./fixtures](../../frontend/platform-e2e/fixtures.ts) tells, and [./clipboard](../../frontend/platform-e2e/clipboard.ts) and
  [./paper](../../frontend/platform-e2e/paper.ts) do that for the clipboard and for print. First show that an empty page does the same.
- A screenshot of Playwright makes WebKit lay out the whole page again. Measure before you take one.
- It is no iPhone. Sound, the swipe itself, the keyboard on the screen and the Home Screen need [a real one](tickets/U18.md).

## Finish the ticket

| Scope | Working directory | Checks |
| --- | --- | --- |
| Backend code | `backend/` | `uv run ruff check`, `uv run basedpyright`, `uv run pytest -n auto --dist worksteal` |
| Frontend code | `frontend/` | `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:run`, `npm run build` |
| Platform UI or a changed journey | `frontend/` | `npx playwright test --config playwright.platform.config.ts` |
| Shared API contract | Both | Run the affected client and server checks above, including the signed-in journey |

`npm run build` produces `dist-platform/platform.html`. Playwright builds
and serves its own unminified development bundle, which polls every 50 ms.
A successful browser run alone cannot verify the production build.

A test marked `alone` checks a time limit. If it fails beside others, run `uv run pytest -m alone`, as CI does.
Mark every test that holds a time under 10 s, or better, check what was done instead of how long it took.
[test_platform_timing.py](../../backend/tests/test_platform_timing.py) refuses the others, and a test clock set from the real time.

Mark a test `long` if it takes over 15 s in CI. Long tests then start first, and none holds up a job that is otherwise done.
Each backend job lists its slowest tests.

Mark a test `docs` if it reads a file in `docs/` or an `AGENTS.md`. A pull request that changes only docs and Markdown runs
[`checks.yml`](../../.github/workflows/checks.yml) and skips the rest of CI, so without the mark the test first fails in the next pull request that changes code.

Include the [roadmap and evidence checks](#check-the-roadmap-and-evidence).
In the assigned ticket, fill in one `## Verification` section with the tested
commit, commands and outcomes, one [proof table](#record-a-result) and changed
contracts. State final results only and update them in place.

Leave partial, failed and unverified criteria unticked, including the ticket's
[shared criteria](acceptance.md#shared-criteria). Each one **blocks the
ticket**, with no waivers. The ticket is finished only when every criterion is
met and its PR is ready. A draft PR is unfinished work. Log pre-existing bugs,
gaps and [decisions that qualify](followups.md#what-to-log) in the register,
never unmet criteria.

| Goes in | What |
| --- | --- |
| Ticket | Tested commit, commands, proof table, changed contracts, downstream handoffs, register IDs |
| [PR comment](#review-comments) | Review rounds, the attack pass, diagnoses |
| PR body | A failure that passed on rerun. If it is not from this ticket, log it as a gap too |
| Nowhere | Fix history, differences from the plan, screenshots described one by one |

A ticket whose criteria commit predates this rule may keep the form it started with.

### Review comments

Post one PR comment per review round, and one for the attack pass if it ran.

```md
**Review round 1** · `<reviewed SHA>` · Spec (<model>) · Standards (<model>)
- SPEC-1 blocking · <finding in one line> → fixed in `<sha>`, `<test>`
- Open blockers · <IDs, or none>
```

- List blocking findings only. Say who closed or withdrew each one.
- Never commit review history to the ticket or write a commit only to record a round.

### Python type baseline

`uv run basedpyright` checks `platform_app`, `platform_deploy` and `scripts`. Errors that predate the check are listed in `backend/.basedpyright/baseline.json`. Only others fail.

| You see | Do |
| --- | --- |
| An error in code you added | Fix it. Never add it to the baseline |
| An old error, because you edited its line | Fix it if small. Otherwise run `uv run basedpyright --writebaseline` and check that the file gained nothing else |
| “Baselined errors changed” in CI or `preflight` | You fixed an old error. Run `uv run basedpyright` and commit the smaller baseline |
| A merge conflict in the baseline | Take main’s version, run `uv run basedpyright` and commit the result |

## Ticket workflow commands

Run from `backend/`: `uv run python -m scripts.ticket_workflow <command>`. They use Git and `gh`. They never merge, force-push, delete a branch or judge a review.

| Command | Does |
| --- | --- |
| `start <ID>` | Checks the row, prerequisites, trigger and open PRs on `origin/main`. Then creates `.claude/worktrees/stockpot-<id>`, or resumes the ticket's branch. Prints where to keep `progress.md`. Add `--agent codex` or `--agent pi` to name the branch, and `--trigger-met` once Dylan confirms a deferred trigger |
| `draft <ID>` | Checks that the criteria commit holds only docs, pushes it and opens the draft PR |
| `criteria <ID>` | Fails on a criterion reworded, removed or cut since the criteria commit or `origin/main`, and on a shared criterion with neither a box nor a reason. Lists each [amendment](implementation.md#amend-a-criterion) and other changed text for the reviewer |
| `preflight <ID>` | Before each review round. Checks for a clean tree, no committed file that `.gitignore` lists, the criteria, the [record](#record-checks) and the roadmap. Then runs Ruff, Python and frontend types, ESLint, Prettier, the test files the branch changes and whether the [API types](implementation.md#types-of-the-api) are current. Needs no PR |
| `ready <ID> --reviewed <sha>` | Checks commits, PR title and body, CI, criteria, [record](#record-checks) and roadmap, and that nothing outside `docs/` changed since the reviewed commit. Add `--mark` to mark the PR ready. Add `--wait` to wait up to 45 minutes for CI once every other gate holds. It stops at the first failed check |
| `merges <PR> [<PR>...]` | For the coordinator, before merging a PR that changes routes or models after another one did, or that uses types which main has changed. Merges them in that order onto `origin/main` in a temporary folder, then checks the API types and the type check after each. Stops at the first PR that fails. About 20 s for each |
| `cleanup` | Lists merged worktrees that can go and why others stay. Add `--apply`, with names for only some, to remove them |

| Exit | Meaning |
| --- | --- |
| 0 | The step is done or every check holds |
| 1 | Refused, with the reason |
| 2 | Unusable arguments, or Git or `gh` failed |

- **Reviews** · `ready` trusts the SHA you give it. In Pi it reads the recorded rounds instead.
- **Cleanup** · Branches stay. A worktree stays if it is locked, in use, has commits outside its merged PR, or holds any file a build cannot recreate, including ignored ones such as databases. Windows programs are not visible from WSL, so close Codex on that worktree first.

### Record checks

`preflight` and `ready` both fail on these.

- **Tested** · No `Tested` commit covers the code on the branch. Docs and other Markdown may change afterwards.
- **Commands** · None is recorded, or one has nothing after it.
- **Tests** · The evidence names a test that neither the branch nor main has.
- **Slots** · `EVIDENCE_PENDING`, `__SHA__`, `<sha>` or `TBD` is still there.
- **Register** · A gap says `Closed` or `Resolved` while a PR it names has not merged. `Fixed by #<PR>` is fine in that PR.
- **Maps** · A module in `backend/platform_app` or `frontend/src/platform` has no link in the `AGENTS.md` beside it.

## Check the roadmap and evidence

Run from `backend/`. The tool reads the [roadmap rows](tickets/README.md) and ticket files. It never contacts GitHub.

| Command | Use |
| --- | --- |
| `uv run python -m scripts.platform_tickets` | Before review. Same as `--check`. Changes nothing |
| `uv run python -m scripts.platform_tickets --update` | After a row changes. Rewrites the roadmap counts, ready list and graph data |
| `uv run python -m scripts.platform_tickets --sync-merged --pr-snapshot <file>` | [After a merge](#after-a-merge). GitHub runs it for you |
| `uv run python -m scripts.platform_tickets --evidence F04` | Before review. Prints one ticket's report to attach |

| Exit | Meaning |
| --- | --- |
| 0 | No finding. With `--evidence`, every criterion passed with evidence |
| 1 | Findings, a refused update, or a criterion that is not passed |
| 2 | Unusable arguments or input |

**Pull request state** · Without a snapshot, PRs are listed as unverified. Save one outside the repository, then add `--pr-snapshot` to any command.

```sh
gh pr list --state all --limit 500 --json number,state,isDraft,mergeCommit > /tmp/prs.json
uv run python -m scripts.platform_tickets --check --pr-snapshot /tmp/prs.json
```

**Conflicts** · Correct the row, header or PR record by hand. `--update` writes nothing until they agree. It leaves the snapshot SHA, dates and graph notes to you and lists the labels to check.

**Another copy** · Add `--root <folder>` to try an update on a copy of the repository first.

### After a merge

The [ticket sync](../../.github/workflows/ticket-sync.yml) runs on every push to main. It marks each merged ticket in its header and row, moves the snapshot SHA and date, refreshes the derived views and commits the result. Pull main before editing a ticket by hand.

- **Which ticket** · The PR its row names. Otherwise the ticket ID that starts the PR title or ends it in brackets, such as `E05A: Save meals` or `Save meals (E05A)`.
- **Left to you** · An unticked or missing acceptance box, a Deferred row, two PRs or two tickets for one merge, or a record that disagrees. The job fails and names the ticket. Correct it by hand, or fix the PR title and rerun the job.
- **Never recorded** · A PR into another branch, or one whose `Revert "…"` PR also merged. Undo the row and header of a reverted ticket yourself.

To run it locally:

```sh
gh pr list --state all --limit 1000 --json number,title,state,isDraft,mergeCommit,baseRefName,mergedAt > /tmp/prs.json
uv run python -m scripts.platform_tickets --sync-merged --pr-snapshot /tmp/prs.json
```

### Record a result

Use one table under `## Verification`, with one row per proof. It is the only place that maps criteria to tests. Put nothing under the boxes.

- Start it at the Ready check with the planned tests. Correct a row when its test changes. The tick says that it passed.
- Group criteria that share a proof, such as `A1, A4–A6`.
- Name backend tests and nothing else, such as `` `test_meal_saves` ``.
- Lead with `Passed` once a browser test, command, link or inspection has passed. Until then lead with `Not run`, `Partial` or `Failed`.

```md
- [x] E05A-A1 Saving a meal keeps its dishes.
- [x] E05A-A2 A retry saves once.
- [x] E05A-A3 A phone user can save by touch.
- [ ] E05A-A4 A stale save returns 409.
- [ ] E05A-A5 The list shows every meal.
- [ ] E05A-A6 A keyboard user can save.

## Verification

| Criteria | Proof |
| --- | --- |
| A1, A2 | `test_meal_saves_once` |
| A3 | Passed · `e05a.spec.ts` “by touch at 390 px” |
| A4 | Failed · `test_stale_save` returns 200 |
| A5 | Partial · first page only |
| A6 | Not run · `e05a.spec.ts` “by keyboard” |
```

- A `Planned` line, a plan column, a proof plan or a “Verification steps” section is not evidence. A ticked box without evidence is unverified.
- Other wording is unclear and is not passed. A pass beside a word such as `failed`, `blocked` or `not run` does not count either, even in code or quotes. Put a failure the test provokes in the criterion, not in its evidence.
- A result word in a heading, an introduction or a column title applies to the rows below it.
- `--check` lists unclear evidence for the reviewer without failing. `--evidence` fails on it.
- Record the run as ``Tested `5d6e7f8` ``, then each command with its final result in a `Command`, `Result` table.
- Merged tickets hold evidence under or on their boxes. The tool still reads both forms.
- For S18–S20 add a box or an exclusion with a reason, such as `Inapplicable · S18–S20 no new persistence`.
- The report shows what a ticket records. Reviewers judge whether it is true and whether an exclusion is right.
