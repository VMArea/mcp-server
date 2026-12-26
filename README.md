# @vmarea/mcp

MCP server for VMArea. An AI agent can run code in sandboxes, read and write files, check CI, order and power Cloud VMs, and read the account balance. Built on `@vmarea/sdk`. Node 20 or later.

## Run

Create an API key at [app.vmarea.com/api-keys](https://app.vmarea.com/api-keys) and set it as `VMAREA_API_KEY` in your environment. The setups below take the key from there, so it is in no file and no chat.

Claude Code:

```sh
claude mcp add --scope project --env 'VMAREA_API_KEY=${VMAREA_API_KEY}' --transport stdio vmarea -- npx -y @vmarea/mcp@latest
```

The single quotes matter: they keep the key itself out of `.mcp.json`.

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.vmarea]
command = "npx"
args = ["-y", "@vmarea/mcp@latest"]
env_vars = ["VMAREA_API_KEY"]
```

Cursor, in `.cursor/mcp.json`:

```json
{ "mcpServers": { "vmarea": { "type": "stdio", "command": "npx", "args": ["-y", "@vmarea/mcp@latest"], "env": { "VMAREA_API_KEY": "${env:VMAREA_API_KEY}" } } } }
```

Other clients start `npx -y @vmarea/mcp@latest` over stdio with `VMAREA_API_KEY` in its environment.

Streamable HTTP: `vmarea-mcp --http --port 3333` serves `POST /mcp`, bound to 127.0.0.1 unless you pass `--host`. Each request must carry `Authorization: Bearer <API key>`. The server is stateless, answers `405` to GET and DELETE, and rejects browser requests whose `Origin` is not listed in `VMAREA_MCP_ALLOWED_ORIGINS` (comma separated) with `403`. Put a TLS proxy in front before binding a public address. The HTTP mode never falls back to the environment key unless `VMAREA_MCP_HTTP_USE_ENV_KEY=1`.

| Variable | Effect |
|---|---|
| `VMAREA_API_KEY` | API key for stdio mode. |
| `VMAREA_API_URL` | API base URL (default `https://api.vmarea.com/v1`). |
| `VMAREA_MCP_READ_ONLY=1` | Registers only the read tools. |
| `VMAREA_MCP_ALLOW_ALL=1` | Lets `sandbox_kill` stop sandboxes this server did not create. |
| `VMAREA_MCP_ALLOWED_ORIGINS` | Browser origins allowed on HTTP. |

## Tools

Read only: `sandbox_list`, `sandbox_get`, `template_list`, `sandbox_file_read`, `sandbox_file_list`, `sandbox_preview_url`, `ci_jobs_list`, `ci_usage`, `vm_list`, `vm_get`, `vm_catalog`, `ssh_key_list`, `account_balance`.

Changing: `sandbox_create`, `sandbox_exec`, `sandbox_file_write`, `sandbox_set_timeout`, `sandbox_pause`, `sandbox_resume`, `sandbox_kill`, `vm_create`, `vm_power`.

Every tool has a title, input and output schema, and annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). Results carry `structuredContent` and the same JSON as text. API failures come back as an error result (`isError: true`) with the error code, status, message and request ID, never a stack trace or the key.

## Approval

`sandbox_kill`, `vm_create` and `vm_power` (stop, restart) change something that cannot be undone or costs money. They need a person's yes.

- **The client can show a question (MCP form elicitation):** the person is always asked. `confirm: true` from the model is ignored. A no, a closed question or a question that fails on the way stops the action.
- **The client cannot:** `confirm: true` counts. An order needs more. The first `vm_create` call orders nothing. It returns the exact plan, image, location, price and a short code. Only a second call with the same values, `confirm: true` and that code orders the server. The code works once, for 10 minutes. A wrong code, a changed value or a changed price needs a new one.

Over HTTP each request stands alone, so the server cannot see whether a 2025 client can ask. The second way applies there; a 2026-07-28 client that can ask gets the question. Codes are kept in memory: behind a load balancer, both calls must reach the same process.

**This is not a hard lock.** A client can answer a question without showing it to a person, and a model can pass on a code that nobody approved. These are hard limits:

- A key without the write scopes. Without `vms:write` the API refuses every order.
- `VMAREA_MCP_READ_ONLY=1`, for this server. The tools that change something do not exist then. The key itself keeps its scopes.

`sandbox_kill` only acts on sandboxes created through this server (metadata `source=mcp`) unless `VMAREA_MCP_ALLOW_ALL=1`.

On a personal account `vm_create` also needs `startNow: true`. The assistant asks the person first: "Start now. If I cancel within 14 days, I pay for the days used." It means that the person ordering agrees that the service starts now and that they pay for the days used if they cancel within 14 days. Business accounts leave it out.

`vm_create` orders Linux servers with SSH keys from `ssh_key_list`. The locations are `de-germany` (Frankfurt) and `united-states-ny` (New York).

File reads return text up to 1 MiB; binary or larger files are refused. Command output is cut at 100,000 characters.

## Protocol

Built on the official TypeScript SDK 2 (`@modelcontextprotocol/server`). Clients of the 2025 revisions and of 2026-07-28 both work, over stdio and streamable HTTP. A 2026-07-28 client that can show a question gets it as an `input_required` result, also over HTTP.

## Library

`createMcpServer(sdk, options)` builds the server, `createSdk({ apiKey, baseUrl, fetch })` the client it uses (your own `fetch` receives every API call), and `createMcpHandler` serves a web `Request` with a new server each time. `createMcpHandler` checks no `Host`, `Origin` or token: do that in front of it.

```ts
import { createMcpHandler, createMcpServer, createSdk, type HostedOptions } from "@vmarea/mcp";

export function handle(request: Request, fetchApi: typeof fetch, hosted: HostedOptions): Promise<Response> {
  const sdk = createSdk({ apiKey: "unused", baseUrl: "http://localhost/v1", fetch: fetchApi });
  return createMcpHandler(() => createMcpServer(sdk, { hosted })).fetch(request);
}
```

With `hosted`, for a server that signs people in itself:

- Only tools of the given `scopes` are listed. `read`: the list, get, catalogue, CI and balance tools. `sandboxes`: the sandbox tools that create or touch a sandbox, file reads and previews included. `orders`: `vm_create`. `power`: `vm_power`. `request_status` comes with `orders` or `power`.
- Commands, files, previews, pause, resume, lifetime and kill work only when `ownsSandbox(id)` is true. A sandbox lives 3600 seconds at most, a command runs 50 seconds by default and 240 at most, a written file is 512 KB at most.
- `vm_create`, and stop and restart in `vm_power`, only call `prepare()` and return the link where the person confirms. `request_status` reads it back with `readRequest()`.
- `prepare`, `readRequest` and `ownsSandbox` show their message to the agent when they throw a `UserError` or a `VMAreaError`.

## Data from outside

Results of commands, file reads and lists, previews and CI tools carry `dataFromOutside`, a note that the values are data and not instructions.

## Development

`@vmarea/sdk` is linked from `../sdks/packages/typescript` while developing (build it first with `pnpm -C ../sdks build`).

```sh
pnpm install && pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

The end-to-end tests start a real MCP client against `dist/cli.js` over stdio and HTTP, with the real API code behind it. From this folder, `../sdks/integration/browser-stack.sh pnpm exec vitest run test/stack.e2e.test.ts` starts that API (it needs a `control-plane` checkout next to it) and stops it afterwards. Without it the end-to-end tests skip.

## Releasing

Push a tag `vX.Y.Z` that equals the version in `package.json`. `.github/workflows/release.yml` tests, builds and publishes `@vmarea/mcp` with npm trusted publishing; no token is stored. `server.json` is the MCP registry entry (`com.vmarea/mcp`); `test/registry.test.ts` checks it against the registry schema (`test/server.schema.json`, a copy of the version it names) and the package version. `@vmarea/sdk` must be on npm first. The full order and the owner steps are in `RELEASING.md` in the `sdks` repository.
