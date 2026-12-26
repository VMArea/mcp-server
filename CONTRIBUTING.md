# Contributing to the VMArea MCP server

Bug reports and pull requests are welcome. Open an issue first for a new tool or a change to how approval works.

## Set up

You need Node 20 or later and pnpm. The server uses `@vmarea/sdk` from a checkout next to it, so clone both repositories into the same folder and build the SDK first:

```sh
git clone https://github.com/VMArea/sdks.git
git clone https://github.com/VMArea/mcp-server.git
(cd sdks && pnpm install && pnpm build)
cd mcp-server && pnpm install
```

## Check a change

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

These tests need no API key. The end-to-end tests that need our API server skip themselves; we run them before a release.

To try your build in a client, start `node dist/cli.js` with `VMAREA_API_KEY` set.

## Tools

- Every tool has a title, input and output schemas and the MCP annotations, such as `readOnlyHint` and `destructiveHint`.
- A tool that costs money or deletes something needs approval. Follow `vm_create` or `sandbox_kill`.
- The API key and stack traces never appear in a result.
- Add the tool to the table in the README and a line to `CHANGELOG.md`.

The server uses the official TypeScript SDK for MCP and speaks protocol revisions up to 2025-11-25.

Contributions are licensed under [Apache 2.0](LICENSE).
