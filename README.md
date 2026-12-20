# @vmarea/mcp

MCP server for VMArea. Lets an AI agent run code in sandboxes, check CI, manage cloud servers and read the account balance. Built on `@vmarea/sdk`.

## Run

Stdio (Claude Desktop, Claude Code, any MCP client):

```json
{ "mcpServers": { "vmarea": { "command": "npx", "args": ["-y", "@vmarea/mcp"], "env": { "VMAREA_API_KEY": "vma_live_..." } } } }
```

Streamable HTTP: `vmarea-mcp --http --port 3333` serves `POST /mcp`. Each request needs `Authorization: Bearer <VMAREA_API_KEY>` (or set `VMAREA_API_KEY` as the default).

## Tools

| Tool | Does |
|---|---|
| `sandbox_create` | Create a sandbox (default timeout 600 s, metadata `source=mcp`) |
| `sandbox_list`, `sandbox_pause`, `sandbox_resume`, `sandbox_kill` | Manage sandboxes |
| `sandbox_exec` | Run a command, returns exit code, stdout, stderr |
| `sandbox_file_write`, `sandbox_file_read`, `sandbox_file_list` | Files (reads up to 1 MiB of text) |
| `sandbox_preview_url` | Open ports and preview URLs |
| `ci_jobs_list`, `ci_usage` | CI jobs and usage |
| `vm_list`, `vm_create`, `vm_power` | Cloud servers; power is start, stop or restart |
| `account_balance` | Balance and burn rate, read-only |

## Safety

`sandbox_kill` only acts on sandboxes created through this server unless `VMAREA_MCP_ALLOW_ALL=1`. Use an API key with only the scopes you want the agent to have. `vm_create` spends money; scope the key accordingly.

## Development

`@vmarea/sdk` is linked from `../sdks/packages/typescript` (build it first: `pnpm -C ../sdks build`; rerun `pnpm install` after SDK changes).

```sh
pnpm install && pnpm typecheck && pnpm lint && pnpm test && pnpm build
```
