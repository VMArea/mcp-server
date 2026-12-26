// Builds the MCP server and runs it over stdio or streamable HTTP (stateless, one POST endpoint at /mcp), for clients of the 2025 and the 2026-07-28 protocol.
import { createHash } from "node:crypto";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { type StdioServerHandle, serveStdio } from "@modelcontextprotocol/server/stdio";
import { Approvals } from "./approvals.js";
import { VERSION } from "./version.js";
import { type Sdk, type ToolOptions, registerTools } from "./tools.js";

const INSTRUCTIONS = "Tools for VMArea sandboxes, cloud servers, CI and the account balance. Actions that cost money or destroy data need the user's approval. Never answer for the user.";
const HOSTED_INSTRUCTIONS = "Tools for VMArea sandboxes, cloud servers, CI and the account balance. Sandboxes cost money while they run. Server orders, stops and restarts happen only after the person confirms on a VMArea page: give them the link.";

export function createMcpServer(sdk: Sdk, opts: ToolOptions = {}): McpServer {
  const server = new McpServer({ name: "vmarea", version: VERSION }, { instructions: opts.hosted ? HOSTED_INSTRUCTIONS : INSTRUCTIONS });
  registerTools(server, sdk, opts);
  return server;
}

export function runStdio(sdk: Sdk, opts: ToolOptions = {}): StdioServerHandle {
  const approvals = opts.approvals ?? new Approvals();
  return serveStdio(() => createMcpServer(sdk, { ...opts, approvals }));
}

export interface HttpOptions extends ToolOptions {
  port?: number;
  /** Defaults to 127.0.0.1. Bind a public address only behind a TLS-terminating proxy. */
  host?: string;
  /** Origins allowed to call from a browser. Requests without an Origin header (non-browser clients) are always allowed. */
  allowedOrigins?: string[];
  /** Largest request body in bytes. Default 1 MiB. */
  maxBodyBytes?: number;
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
};
const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", error: { code, message }, id: null });

async function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw Object.assign(new Error("too large"), { status: 413 });
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("invalid json"), { status: 400 });
  }
}

/**
 * Stateless streamable HTTP endpoint at /mcp. `getSdk` maps the request's Authorization header to an SDK client and throws when the caller is not allowed;
 * the key is never read from anywhere else unless the caller's function does so.
 */
export function runHttp(getSdk: (authorization: string | undefined) => Sdk, opts: HttpOptions = {}): Promise<Server> {
  const allowed = new Set(opts.allowedOrigins ?? []);
  const limit = opts.maxBodyBytes ?? 1024 * 1024;
  const approvals = new Approvals();
  const http = createServer((req, res) => {
    void (async () => {
      if (req.url?.split("?")[0] !== "/mcp") return void res.writeHead(404).end();
      const origin = req.headers.origin;
      if (origin !== undefined && !allowed.has(origin)) return json(res, 403, rpcError(-32000, "Origin not allowed"));
      if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
      let sdk: Sdk;
      try {
        sdk = getSdk(req.headers.authorization);
      } catch {
        return json(res, 401, rpcError(-32001, "Missing or invalid Authorization: Bearer <API key>"), { "WWW-Authenticate": "Bearer" });
      }
      let body: unknown;
      try {
        body = await readBody(req, limit);
      } catch (e) {
        const status = (e as { status?: number }).status ?? 400;
        if (status === 413) res.once("finish", () => req.destroy());
        return json(res, status, rpcError(status === 413 ? -32000 : -32700, status === 413 ? "Request body too large" : "Parse error"), status === 413 ? { Connection: "close" } : {});
      }
      const toolOpts = { ...opts, approvals, caller: createHash("sha256").update(req.headers.authorization ?? "").digest("hex") };
      const handler = createMcpHandler(() => createMcpServer(sdk, toolOpts));
      const gone = new AbortController();
      res.on("close", () => {
        gone.abort();
        void handler.close();
      });
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      const answer = await handler.fetch(new Request(`http://localhost${req.url}`, { method: "POST", headers, signal: gone.signal }), { parsedBody: body });
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      if (answer.body) await pipeline(Readable.fromWeb(answer.body as ReadableStream), res);
      else res.end();
    })().catch(() => {
      if (!res.headersSent) json(res, 500, rpcError(-32603, "Internal error"));
      else res.end();
    });
  });
  return new Promise((resolve) => http.listen(opts.port ?? 3333, opts.host ?? "127.0.0.1", () => resolve(http)));
}
