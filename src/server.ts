// Builds the MCP server and runs it over stdio or streamable HTTP.
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type Sdk, type ToolOptions, registerTools } from "./tools.js";

export function createMcpServer(sdk: Sdk, opts: ToolOptions = {}): McpServer {
  const server = new McpServer({ name: "vmarea", version: "0.1.0" });
  registerTools(server, sdk, opts);
  return server;
}

export async function runStdio(sdk: Sdk, opts: ToolOptions = {}): Promise<void> {
  await createMcpServer(sdk, opts).connect(new StdioServerTransport());
}

/** Stateless streamable HTTP endpoint at /mcp. The caller supplies the SDK per request (for example from the bearer token). */
export function runHttp(getSdk: (authorization: string | undefined) => Sdk, opts: ToolOptions & { port?: number; host?: string } = {}) {
  const http = createServer(async (req, res) => {
    if (req.url?.split("?")[0] !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    let sdk: Sdk;
    try {
      sdk = getSdk(req.headers.authorization);
    } catch (e) {
      res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
      return;
    }
    const server = createMcpServer(sdk, opts);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  return new Promise<import("node:http").Server>((resolve) => http.listen(opts.port ?? 3333, opts.host ?? "127.0.0.1", () => resolve(http)));
}
