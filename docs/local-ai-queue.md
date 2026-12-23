# Queued local recipe conversion

Set `queued: true` on a `RECIPE_LOCAL_AI_PROVIDERS` entry to use a local queue adapter.
The default remains the existing synchronous Ollama interface. For example,
configure a loopback endpoint and the adapter's advertised model name.

```json
{"Local-AI":{"endpoint":"http://127.0.0.1:11439","model":"Qwen3-auto","queued":true}}
```

The adapter must implement the same local-only `GET /api/status` and
`GET /api/tags` checks as the local provider. It accepts the generation payload
at `POST /api/queue` and returns a UUID `job_id` and `status: queued`.
`GET /api/queue/{uuid}` returns queued, paused, running, failed, cancelled,
or completed status. A completed response includes a JSON string in
`response` using the same recipe and uncertainties envelope as Ollama.
`POST /api/queue/{uuid}/cancel` accepts an empty object and returns a
`cancelled` boolean. Running work may continue after discard.

The draft owns its request reference in Stockpot's database. Reopening the
draft and opening the local provider panel resumes status checks. A completed
result must be retrieved explicitly and approved through the normal review
flow. Changes to the saved draft or provider invalidate the old request.
An uncertain submission must be discarded before retrying.

The adapter and its host queue may retain prompts and results on the host PC.
Discarding the Stockpot reference does not delete the host's stored history.
Keep the adapter private and follow the host queue's retention policy.
