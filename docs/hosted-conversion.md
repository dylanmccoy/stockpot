# Hosted recipe conversion

Hosted conversion is disabled by default. The household administrator may configure
an OpenAI-compatible chat completions endpoint using
`RECIPE_HOSTED_AI_PROVIDERS` in the backend environment. Each named entry requires
an HTTPS endpoint ending in `/chat/completions`, a model and an API key. Set
`enabled` to true for each provider the household may use. For example, the
configuration has this shape, with the key supplied through the server's secret
management mechanism.

```json
{"cloud":{"endpoint":"https://provider.example/v1/chat/completions","model":"model-name","api_key":"<server-side key>","enabled":true,"timeout_seconds":60}}
```

The conversion reviewer shows the destination and exact request payload before
asking for consent. Opening the reviewer, selecting a provider, previewing and
cancelling make no provider requests. Each submission requires consent for the
current preview. The server supplies the authorization header over TLS and
refuses redirects. Responses enter the normal editable review and approval flow.
A failed request leaves the draft available for retry or manual completion.
Manual conversion and cooking work without any provider configuration.
