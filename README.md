<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/banner-dark.png">
  <img src="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/banner-light.png" alt="VMArea MCP server: sandboxes, CI and Cloud VMs as tools for your AI agent" width="100%">
</picture>

# VMArea MCP server

[![CI](https://img.shields.io/github/actions/workflow/status/VMArea/mcp-server/ci.yml?branch=main&label=CI&style=flat-square&labelColor=0B0C0E)](https://github.com/VMArea/mcp-server/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/@vmarea/mcp?label=npm&style=flat-square&labelColor=0B0C0E&color=C6F432)](https://www.npmjs.com/package/@vmarea/mcp)
[![npm downloads per month](https://img.shields.io/npm/dm/@vmarea/mcp?label=downloads&style=flat-square&labelColor=0B0C0E&color=C6F432)](https://www.npmjs.com/package/@vmarea/mcp)
[![Version in the MCP registry](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fregistry.modelcontextprotocol.io%2Fv0.1%2Fservers%2Fcom.vmarea%252Fmcp%2Fversions%2Flatest&query=%24.server.version&label=MCP%20registry&prefix=v&style=flat-square&labelColor=0B0C0E&color=C6F432)](https://registry.modelcontextprotocol.io/v0.1/servers/com.vmarea%2Fmcp/versions/latest)
[![Supported Node versions](https://img.shields.io/node/v/@vmarea/mcp?label=node&style=flat-square&labelColor=0B0C0E&color=C6F432)](https://www.npmjs.com/package/@vmarea/mcp)
[![License: Apache 2.0](https://img.shields.io/github/license/VMArea/mcp-server?style=flat-square&labelColor=0B0C0E&color=C6F432)](https://github.com/VMArea/mcp-server/blob/main/LICENSE)

An MCP server that lets an AI agent run code in [VMArea](https://vmarea.com) sandboxes, check CI jobs, and order and manage Cloud VMs.

<p>
  <a href="https://docs.vmarea.com/en/sdks/mcp/"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/docs-dark.svg"><img src="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/docs-light.svg" alt="" width="16" height="16" align="absmiddle"></picture>&nbsp;Docs</a>&nbsp;&nbsp;
  <a href="https://app.vmarea.com"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/dashboard-dark.svg"><img src="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/dashboard-light.svg" alt="" width="16" height="16" align="absmiddle"></picture>&nbsp;Dashboard</a>&nbsp;&nbsp;
  <a href="https://status.vmarea.com"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/status-dark.svg"><img src="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/status-light.svg" alt="" width="16" height="16" align="absmiddle"></picture>&nbsp;Status</a>&nbsp;&nbsp;
  <a href="https://vmarea.com/en/contact/"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/support-dark.svg"><img src="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/support-light.svg" alt="" width="16" height="16" align="absmiddle"></picture>&nbsp;Support</a>&nbsp;&nbsp;
  <a href="https://github.com/VMArea/mcp-server/blob/main/CHANGELOG.md"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/changelog-dark.svg"><img src="https://raw.githubusercontent.com/VMArea/mcp-server/main/.github/assets/changelog-light.svg" alt="" width="16" height="16" align="absmiddle"></picture>&nbsp;Changelog</a>
</p>

## Set up

You need Node 20 or later. [Create an API key](https://app.vmarea.com/api-keys) with only the scopes the agent needs, and set it as `VMAREA_API_KEY` in your environment. The configurations below refer to that variable, so the key itself is in no file.

### Claude Code

```sh
claude mcp add --scope project \
  --env 'VMAREA_API_KEY=${VMAREA_API_KEY}' \
  --transport stdio vmarea \
  -- npx -y @vmarea/mcp@latest
```

Keep the single quotes. Without them your shell writes the key into `.mcp.json`.

### Cursor

Add this to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "vmarea": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@vmarea/mcp@latest"],
      "env": {
        "VMAREA_API_KEY": "${env:VMAREA_API_KEY}"
      }
    }
  }
}
```

### Codex

Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.vmarea]
command = "npx"
args = ["-y", "@vmarea/mcp@latest"]
env_vars = ["VMAREA_API_KEY"]
```

Any other client can start `npx -y @vmarea/mcp@latest` over stdio with `VMAREA_API_KEY` in its environment.

## Tools

| Group | Read | Change |
|---|---|---|
| Sandboxes | `sandbox_list`, `sandbox_get`, `sandbox_preview_url`, `template_list` | `sandbox_create`, `sandbox_exec`, `sandbox_set_timeout`, `sandbox_pause`, `sandbox_resume`, `sandbox_kill` |
| Files | `sandbox_file_list`, `sandbox_file_read` | `sandbox_file_write` |
| CI | `ci_jobs_list`, `ci_usage` | |
| Cloud VMs | `vm_list`, `vm_get`, `vm_catalog`, `ssh_key_list` | `vm_create`, `vm_power` |
| Account | `account_balance` | |

File reads return text up to 1 MiB, and command output is cut at 100,000 characters.

## Approval

`sandbox_kill`, `vm_create`, and stop or restart in `vm_power` ask you first if your client can show a question.
If it cannot, the agent has to confirm, and an order also needs a second call with a code that is valid for 10 minutes.
This is not a hard lock, so limit the key's scopes or use read-only mode. See [approval and limits](https://docs.vmarea.com/en/sdks/mcp/#approval).

## Options

| Variable | Effect |
|---|---|
| `VMAREA_API_KEY` | Your API key |
| `VMAREA_API_URL` | API address, `https://api.vmarea.com/v1` by default |
| `VMAREA_MCP_READ_ONLY=1` | Only the tools in the Read column exist |
| `VMAREA_MCP_ALLOW_ALL=1` | `sandbox_kill` also stops sandboxes that this server did not create |

<details>
<summary>Run it over HTTP</summary>

```sh
npx -y @vmarea/mcp@latest --http --port 3333
```

This serves `POST /mcp` on 127.0.0.1 (change it with `--host`). Each request needs the header `Authorization: Bearer <API key>`. Put a TLS proxy in front before you use a public address.

| Variable | Effect |
|---|---|
| `VMAREA_MCP_ALLOWED_ORIGINS` | Browser origins that may connect, separated by commas. Others get `403` |
| `VMAREA_MCP_HTTP_USE_ENV_KEY=1` | Requests without a key use `VMAREA_API_KEY` |

</details>

## Support

Report bugs and ask questions in the [issues](https://github.com/VMArea/mcp-server/issues). For anything about your account, write to [hello@vmarea.com](mailto:hello@vmarea.com). Report security problems to [security@vmarea.com](mailto:security@vmarea.com), not in an issue.

To build your own server on this package, see [docs/library.md](https://github.com/VMArea/mcp-server/blob/main/docs/library.md). To work on the code, see [CONTRIBUTING.md](https://github.com/VMArea/mcp-server/blob/main/CONTRIBUTING.md).

## License

[Apache 2.0](https://github.com/VMArea/mcp-server/blob/main/LICENSE). Copyright 2026 RENEWBYTE LABS LTD.
