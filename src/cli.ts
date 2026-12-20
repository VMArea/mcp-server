#!/usr/bin/env node
// CLI entry: `vmarea-mcp` runs stdio; `vmarea-mcp --http [--port N]` runs streamable HTTP with per-request bearer keys.
import { VMArea } from "@vmarea/sdk";
import { runHttp, runStdio } from "./server.js";

const allowAll = process.env["VMAREA_MCP_ALLOW_ALL"] === "1";
const args = process.argv.slice(2);

if (args.includes("--http")) {
  const i = args.indexOf("--port");
  const port = i >= 0 ? Number(args[i + 1]) : Number(process.env["PORT"] ?? 3333);
  const fallback = process.env["VMAREA_API_KEY"];
  await runHttp(
    (auth) => {
      const key = auth?.replace(/^Bearer\s+/i, "") || fallback;
      if (!key) throw new Error("Missing Authorization: Bearer <VMAREA_API_KEY>");
      return new VMArea({ apiKey: key });
    },
    { allowAll, port },
  );
  console.error(`vmarea-mcp listening on :${port}/mcp`);
} else {
  if (!process.env["VMAREA_API_KEY"]) {
    console.error("VMAREA_API_KEY is not set");
    process.exit(1);
  }
  await runStdio(new VMArea(), { allowAll });
}
