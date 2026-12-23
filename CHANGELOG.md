# Changelog

## 0.1.0

First release. Stdio and stateless streamable HTTP; 21 tools with titles, annotations and output schemas; destructive and costly tools ask the user (elicitation) or need `confirm: true`; the API key never appears in tool output or errors.

- Errors that need the user (`card_verification_required`, `identity_check_required`, `quota_exceeded`, `insufficient_balance`) come back with a short instruction for the model.
- Pause and resume follow the API: a paused sandbox shows `pausing` first, and resume keeps the previous lifetime unless asked otherwise.
- Built on `@vmarea/sdk` 0.1.0, which retries only when repeating a call is safe.
- `server.json` for the MCP registry, as `com.vmarea/mcp`.
