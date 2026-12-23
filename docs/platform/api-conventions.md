# API conventions

[Plan](README.md) · [Glossary](../../CONTEXT.md) · [Implementation guide](implementation.md) · [Google AIPs](https://google.aip.dev/general)

New platform routes follow these rules. They adapt Google's API Improvement Proposals (AIPs) to a JSON API with one client.
Change an existing route only in a PR made for that purpose, with its frontend caller and tests.

## Rules

### Names

Based on [AIP-190](https://google.aip.dev/190) and [AIP-140](https://google.aip.dev/140).

- Use the [glossary](../../CONTEXT.md) term in routes, fields and messages.
- Use one name per concept and one concept per name.

### Errors

Based on [AIP-193](https://google.aip.dev/193).

- Return `detail` as an object with a `code` and a `message`, plus any values the client needs.
- Write `code` in lower snake case and never change it once shipped. The wording of `message` can change.
- The client checks `code` or the HTTP status, never the text of `message`.

```json
{"detail": {"code": "recipe_changed", "message": "This recipe changed. …", "current_revision": "…"}}
```

### Stale edits

Based on [AIP-154](https://google.aip.dev/154). Send what the edit started from. If it is no longer current, return 409 with the current value.
Raise it with `stale_edit` or `recipe_changed` from [stale.py](../../backend/platform_app/stale.py), which lists the codes.

| Started from | Request field | Returned on 409 |
| --- | --- | --- |
| A recipe revision | `base_revision` | `current_revision` |
| An import draft | `draft_id` | `current_draft_id` |
| Any other versioned record | `version` | `version` |
| A preview the user confirmed | `preview_digest` | None. The user previews again |

When one request covers a second record, prefix its field with that record's name, as in `default_version`.

### Approvals and states

Based on [AIP-136](https://google.aip.dev/136) and [AIP-216](https://google.aip.dev/216).

- Give each decision its own route: `POST …/approve`, `…/reject` or `…/cancel`.
- Call a stored record's place in its lifecycle `state`. Only these action routes and background work change it, never a general edit.
- Keep `status` for a computed answer, such as whether an amount is exact or estimated.

### Lists

Based on [AIP-158](https://google.aip.dev/158) and [AIP-157](https://google.aip.dev/157).

- Return an object with a named list, such as `{"recipes": [...]}`, never a bare array.
- If the server caps a list, say so in the reply. Add paging when a list needs it.
- Return a summary of each record: its ID and what the list shows. The record's own `GET` route returns the rest.

### Retried writes

Based on [AIP-155](https://google.aip.dev/155).

- Send the idempotency key as `operation_id` in the body.
- When the body is raw bytes, as in an upload, send it in the `X-Operation-Key` header.

### Updates

Based on [AIP-134](https://google.aip.dev/134) and [AIP-149](https://google.aip.dev/149).

- `PUT` replaces the whole record. Require every field, so one left out is an error, not a default or the saved value.
- `PATCH` changes only the fields sent. One left out keeps its saved value.
- `null` means empty or unknown, never zero and never "not sent".

### Previews

Based on [AIP-163](https://google.aip.dev/163).

- Add `/preview` to the path of the action, or of the collection when several actions share the preview. Use `POST`.
- Send the body the action takes, without `operation_id`.
- Write nothing. Run every check the action runs and report anything it would refuse.
- When the action must apply exactly what was shown, return a `preview_digest` for it to [send back](#stale-edits).

### Background jobs

Based on [AIP-151](https://google.aip.dev/151). Work for the queue or worker never holds up the request that starts it.
Every record that has such work shows its latest job in the same shape, or `null` before the first one.

| Field | Holds |
| --- | --- |
| `job_id` | What a cancel request names |
| `state` | `queued`, `sending`, `submitted`, `uncertain`, `needs_attention`, `complete`, `failed`, `cancelled` or `superseded` |
| `done` | True when nothing more happens until someone acts. The client asks again while it is false, and keeps no list of states |
| `cancelling` | True from a cancel request until the job stops |
| `problem` | A fixed code for what went wrong, or `null` |
| `reason` | The same in words, or `null` |

### Times and quantities

Based on [AIP-142](https://google.aip.dev/142) and [AIP-141](https://google.aip.dev/141).

- Send a moment as ISO 8601 text in UTC, in a field ending in `_at`. This includes deadlines.
- When a local time matters, also send its IANA name, such as `America/New_York`, in `time_zone`.
- End a number with a fixed unit in that unit, such as `remaining_seconds` or `active_minutes`.
- End a count in `_count`. Never give it the name another reply uses for the list.
- Put an amount whose unit varies beside a `unit` field.

## Where we differ from Google

| Google's rule | Ours | Why |
| --- | --- | --- |
| Error code in `reason`, upper case | `code`, lower case | `reason` already holds free text, and evaluation errors already use `code` |
| `request_id` | `operation_id` | Same behavior, already on almost every write |
| `etag` | `base_revision` or `version` | Names what the edit started from |
| `/recipes/{id}:archive` | `/recipes/{id}/archive` | No benefit for one client |
| Full resource names such as `recipes/123` | Plain IDs | No benefit for one client |
| Times end in `_time` | Times end in `_at` | Already consistent |
| 403 for a record the user cannot see | 404 | Hides that another household's record exists |
| 400 for invalid input | 422 | FastAPI's default |
| Version in the path | None | The only client ships with the API |
| `PATCH` only, with a list of the changed fields | `PATCH` or `PUT`, with no such list | JSON already tells a missing field from `null` |
| `validate_only` in the action's body | A `/preview` route | Already used by most previews |
| A separate operation record to poll | The job inside the record it works on | The screen already loads that record |
| A `view` field that picks summary or full | Lists are always summaries | No caller needs both |

Revisit the version rule before anything outside this repository calls the API.

## Existing routes that differ

| Where | Now | Rule |
| --- | --- | --- |
| Routes and fields named `fork`, `cook-plan`, `cooks`, `conversions`, `occurrence_id`, `stage` or `receipts` | Names the glossary avoids | [Names](#names) |
| Refusals other than stale edits | No `code`, and many send `detail` as plain text | [Errors](#errors) |
| Import task checks and food proposals | A stale edit returns no current attempt | [Stale edits](#stale-edits) |
| Import routes | `revision` holds an import draft ID | [Stale edits](#stale-edits) |
| Stock changes and package counts | `expected_version`, `expected_default_version` | [Stale edits](#stale-edits) |
| Stock settings, permanent removal, import regeneration | `preview_token`, `confirmation`, `input_digest` | [Stale edits](#stale-edits) |
| Cooking plan, cook reviews, diagram layout, measurements | `revision_id` holds the recipe revision the edit started from | [Stale edits](#stale-edits) |
| Prompt exchanges | `prompt_sha256` for the previewed prompt | [Stale edits](#stale-edits) |
| `/conversions/{id}/decision` and `/evaluation-runs/{id}/resolve` | One route with the decision in the body | [Approvals and states](#approvals-and-states) |
| Foods | Lifecycle called `status` | [Approvals and states](#approvals-and-states) |
| Lists of recipes, meals, cook records, cook reviews, engineering conversions, prompt exchanges, imports and image sources, and `/components/review` | Bare arrays | [Lists](#lists) |
| Evaluation runs and food proposals | Stop at 50 without saying so | [Lists](#lists) |
| Catalog search, a food's stock history in the catalog, and earlier imports of the same address | Stop at 20 without saying so | [Lists](#lists) |
| Starting an import | Key sent as `X-Import-Key` | [Retried writes](#retried-writes) |
| Deleting an import | Key sent as a header with no upload | [Retried writes](#retried-writes) |
| Lists of recipes, engineering conversions, food proposals and prompt exchanges | Every record in full | [Lists](#lists) |
| Saving a cooking plan | `PUT`. `scale` and `selections` left out are reset, but `checked` and `component_choices` keep their saved values | [Updates](#updates) |
| Saving a grocery list or the recipe view | `PUT` that keeps the saved value of anything left out | [Updates](#updates) |
| Saving a recipe, import draft or meal | `PUT` that resets what is left out. A recipe saved without `components` loses its linked recipes | [Updates](#updates) |
| Editing an engineering conversion | `PATCH` that requires `document` and reads `null` as not sent | [Updates](#updates) |
| `/interchange/preview` | Accepts a food the save then refuses | [Previews](#previews) |
| `/recipes/{id}/cook-plan/preview` | Accepts an archived recipe, which the save refuses | [Previews](#previews) |
| Permanent removal | Previewed by `GET /recipes/{id}/dependencies` | [Previews](#previews) |
| `/stock/settings/preview` | Requires `operation_id` | [Previews](#previews) |
| Import task checks | Own `state` values, `detail` for `reason`, `remote_cancel` for `cancelling` and `stage_id` for `job_id` | [Background jobs](#background-jobs) |
| Food proposals | No `job_id` or `cancelling`, and `not_sent` before the first job | [Background jobs](#background-jobs) |
| Evaluation attempts | No `job_id`, `cancelling` or `reason` | [Background jobs](#background-jobs) |
| Every job | No `done`, so four panels each keep a list of running states | [Background jobs](#background-jobs) |
| Stock settings preview and learning removal | Counts called `balances` and `deleted` | [Times and quantities](#times-and-quantities) |
