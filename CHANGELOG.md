# Changelog

## 0.2.0

- `vm_create` takes `startNow`. On a personal account the assistant asks the person first: they agree that the service starts now and that they pay for the days used if they cancel within 14 days. Without it nothing is ordered and the tool says what to ask.
- Built on `@vmarea/sdk` 0.2.0. An API that does not know the field ignores it; the other tools are unchanged.

## 0.1.0

First release. Stdio and stateless streamable HTTP; 21 tools with titles, annotations and output schemas; destructive and costly tools ask the user (elicitation) or need `confirm: true`; the API key never appears in tool output or errors.

- Errors that need the user (`card_verification_required`, `identity_check_required`, `quota_exceeded`, `insufficient_balance`) come back with a short instruction for the model.
- Pause and resume follow the API: a paused sandbox shows `pausing` first, and resume keeps the previous lifetime unless asked otherwise.
- Built on `@vmarea/sdk` 0.1.0, which retries only when repeating a call is safe.
- `server.json` for the MCP registry, as `com.vmarea/mcp`.
