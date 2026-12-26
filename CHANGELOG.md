# Changelog

## 0.4.0

- Built on `@modelcontextprotocol/server` 2.6. Clients of the 2025 revisions and of 2026-07-28 both work, over stdio and HTTP. A 2026-07-28 client that can show a question is asked, also over HTTP.
- Results of commands, file reads and lists, previews and CI tools carry `dataFromOutside`.
- New `hosted` option for servers that sign people in: tools follow the connection's scopes, sandboxes are limited to the ones it created, and orders, stops and restarts are confirmed on a page. New tool `request_status` there.
- For library users: `createMcpHandler` is exported, `runStdio` returns a handle with `close()` instead of the server, and `fail` takes a `hosted` flag.

## 0.3.1

- New README. No code changes.

## 0.3.0

- When the client can show a question, the person is always asked. `confirm: true` from the model is ignored there, and a question that is declined or fails stops the action. Before, the flag skipped the question.
- When the client cannot, `vm_create` needs two calls. The first orders nothing and returns the plan, image, location, price and an `approvalCode` for exactly these values. The second call must carry it. The code works once, for 10 minutes. An agent that sent only `confirm: true` now gets the quote first.
- `vm_create` checks the plan, image and location against the catalogue before it asks, and says which values are valid.
- New tool `ssh_key_list`.
- A clearer message when `VMAREA_API_KEY` is not set, also when a client passes `${VMAREA_API_KEY}` unexpanded.
- Location codes in the tool descriptions are `de-germany` and `united-states-ny`.
- For library users: `createSdk` builds the client with the SSH key list, and the option `noElicitation` is gone.

## 0.2.0

- `vm_create` takes `startNow`. On a personal account the assistant asks the person first: they agree that the service starts now and that they pay for the days used if they cancel within 14 days. Without it nothing is ordered and the tool says what to ask.
- Built on `@vmarea/sdk` 0.2.0. An API that does not know the field ignores it; the other tools are unchanged.

## 0.1.0

First release. Stdio and stateless streamable HTTP; 21 tools with titles, annotations and output schemas; destructive and costly tools ask the user (elicitation) or need `confirm: true`; the API key never appears in tool output or errors.

- Errors that need the user (`card_verification_required`, `identity_check_required`, `quota_exceeded`, `insufficient_balance`) come back with a short instruction for the model.
- Pause and resume follow the API: a paused sandbox shows `pausing` first, and resume keeps the previous lifetime unless asked otherwise.
- Built on `@vmarea/sdk` 0.1.0, which retries only when repeating a call is safe.
- `server.json` for the MCP registry, as `com.vmarea/mcp`.
