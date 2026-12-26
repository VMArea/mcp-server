#!/usr/bin/env node
// CLI entry: `vmarea-mcp` runs stdio; `vmarea-mcp --http [--port N] [--host H]` runs streamable HTTP where every request brings its own bearer key; `--version` and `--help` print and exit.
import { runHttp, runStdio } from "./server.js";
import { KEY_MISSING, createSdk, readKey } from "./sdk.js";
import { VERSION } from "./version.js";

const flag = (name: string): boolean => process.env[name] === "1";
const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const tools = { allowAll: flag("VMAREA_MCP_ALLOW_ALL"), readOnly: flag("VMAREA_MCP_READ_ONLY") };
const baseUrl = process.env["VMAREA_API_URL"];

if (args.includes("--version") || args.includes("-v")) {
  console.log(VERSION);
  process.exit(0);
}

if (args.includes("--help") || args.includes("-h")) {
  console.error("vmarea-mcp [--http [--port N] [--host H]] [--version] [--help]\nEnvironment: VMAREA_API_KEY, VMAREA_API_URL, VMAREA_MCP_READ_ONLY=1, VMAREA_MCP_ALLOW_ALL=1, VMAREA_MCP_ALLOWED_ORIGINS, VMAREA_MCP_HTTP_USE_ENV_KEY=1");
  process.exit(0);
}

if (args.includes("--http")) {
  const port = Number(arg("--port") ?? process.env["PORT"] ?? 3333);
  const host = arg("--host") ?? "127.0.0.1";
  const envKey = flag("VMAREA_MCP_HTTP_USE_ENV_KEY") ? readKey(process.env) : undefined;
  await runHttp(
    (auth) => {
      const key = auth?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? envKey;
      if (!key) throw new Error("missing key");
      return createSdk({ apiKey: key, ...(baseUrl ? { baseUrl } : {}) });
    },
    { ...tools, port, host, allowedOrigins: (process.env["VMAREA_MCP_ALLOWED_ORIGINS"] ?? "").split(",").filter(Boolean) },
  );
  console.error(`vmarea-mcp listening on http://${host}:${port}/mcp`);
} else {
  const apiKey = readKey(process.env);
  if (!apiKey) {
    console.error(KEY_MISSING);
    process.exit(1);
  }
  await runStdio(createSdk({ apiKey, ...(baseUrl ? { baseUrl } : {}) }), tools);
}
