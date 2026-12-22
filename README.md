# @vmarea/mcp

MCP server for VMArea. An AI agent can run code in sandboxes, read and write files, check CI, order and power Cloud VMs, and read the account balance. Built on `@vmarea/sdk`. Node 20 or later.

## Run

Stdio, for Claude Desktop, Claude Code and any MCP client:

```json
{ "mcpServers": { "vmarea": { "command": "npx", "args": ["-y", "@vmarea/mcp"], "env": { "VMAREA_API_KEY": "vma_live_..." } } } }
```

Streamable HTTP: `vmarea-mcp --http --port 3333` serves `POST /mcp`, bound to 127.0.0.1 unless you pass `--host`. Each request must carry `Authorization: Bearer <API key>`. The server is stateless, answers `405` to GET and DELETE, and rejects browser requests whose `Origin` is not listed in `VMAREA_MCP_ALLOWED_ORIGINS` (comma separated) with `403`. Put a TLS proxy in front before binding a public address. The HTTP mode never falls back to the environment key unless `VMAREA_MCP_HTTP_USE_ENV_KEY=1`.

| Variable | Effect |
|---|---|
| `VMAREA_API_KEY` | Key for stdio mode. |
| `VMAREA_API_URL` | API base URL (default `https://api.vmarea.com/v1`). |
| `VMAREA_MCP_READ_ONLY=1` | Registers only the read tools. |
| `VMAREA_MCP_ALLOW_ALL=1` | Lets `sandbox_kill` stop sandboxes this server did not create. |
| `VMAREA_MCP_ALLOWED_ORIGINS` | Browser origins allowed on HTTP. |

## Tools

Read only: `sandbox_list`, `sandbox_get`, `template_list`, `sandbox_file_read`, `sandbox_file_list`, `sandbox_preview_url`, `ci_jobs_list`, `ci_usage`, `vm_list`, `vm_get`, `vm_catalog`, `account_balance`.

Changing: `sandbox_create`, `sandbox_exec`, `sandbox_file_write`, `sandbox_set_timeout`, `sandbox_pause`, `sandbox_resume`, `sandbox_kill`, `vm_create`, `vm_power`.

Every tool has a title, input and output schema, and annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). Results carry `structuredContent` and the same JSON as text. API failures come back as an error result (`isError: true`) with the error code, status, message and request ID, never a stack trace or the key.

## Confirmation

`sandbox_kill`, `vm_create` and `vm_power` (stop, restart) change something that cannot be undone or costs money. If the client supports elicitation the user is asked directly. Otherwise the call fails with a message telling the agent to ask the user and repeat with `confirm: true`. `sandbox_kill` only acts on sandboxes created through this server (metadata `source=mcp`) unless `VMAREA_MCP_ALLOW_ALL=1`. Give the agent a key with only the scopes it needs, and use `VMAREA_MCP_READ_ONLY=1` for monitoring.

File reads return text up to 1 MiB; binary or larger files are refused. Command output is cut at 100,000 characters.

## Protocol

Built on the official TypeScript SDK 1.32, which speaks protocol revisions up to 2025-11-25. Clients that only speak the newest stateless revision (2026-07-28) are not covered yet.

## Development

`@vmarea/sdk` is linked from `../sdks/packages/typescript` while developing (build it first with `pnpm -C ../sdks build`).

```sh
pnpm install && pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

The end-to-end tests start a real MCP client against `dist/cli.js` over stdio and HTTP, with the real API code behind it. From this folder, `../sdks/integration/browser-stack.sh pnpm exec vitest run test/stack.e2e.test.ts` starts that API (it needs a `control-plane` checkout next to it) and stops it afterwards. Without it the end-to-end tests skip.

## Releasing

Push a tag `vX.Y.Z` that equals the version in `package.json`. `.github/workflows/release.yml` tests, builds and publishes `@vmarea/mcp` with npm trusted publishing; no token is stored. `@vmarea/sdk` must be on npm first.

Trusted publishing can only be set on a package that already exists, so the first version of `@vmarea/mcp` is published by hand (`npm publish --access public` from a maintainer account with 2FA). Then run `npm trust github @vmarea/mcp --file release.yml --repo VMArea/mcp-server --env npm --allow-publish` (npm 11.15 or newer), or set the same fields under the package's Settings, Trusted publishing. Without `--allow-publish` the workflow's `npm publish` is refused. Create the `npm` environment in the repository settings.

The official MCP registry checks `mcpName` in the published `package.json` against the server name in `server.json`. `com.vmarea/mcp` is a domain-based name: `mcp-publisher login dns` needs a TXT record on the apex of vmarea.com.
