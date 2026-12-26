// Test helpers: an in-memory MCP client/server pair around a mock SDK, and the real-API harness environment.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { type ClientCapabilities, ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createMcpServer } from "../src/server.js";
import type { Sdk, ToolOptions } from "../src/tools.js";

export async function connect(sdk: Partial<Sdk>, opts: ToolOptions = {}, elicit?: (message: string) => { action: "accept" | "decline" | "cancel"; approve?: boolean }, capabilities: ClientCapabilities = elicit ? { elicitation: {} } : {}) {
  const server = createMcpServer(sdk as Sdk, opts);
  const client = new Client({ name: "test", version: "0" }, { capabilities });
  if (elicit) {
    client.setRequestHandler(ElicitRequestSchema, (req) => {
      const r = elicit(req.params.message);
      return { action: r.action, ...(r.action === "accept" ? { content: { approve: r.approve ?? false } } : {}) };
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, server };
}

export const text = (r: unknown): string => (((r as { content?: { text: string }[] }).content ?? [])[0] ?? { text: "" }).text;

export interface Env {
  apiUrl: string;
  controlUrl: string;
  apiKey: string;
}

export function harnessEnv(): Env | undefined {
  const p = process.env["VMAREA_TEST_ENV"];
  return p && existsSync(resolve(p)) ? (JSON.parse(readFileSync(p, "utf8")) as Env) : undefined;
}

export async function newOrg(env: Env, body: object = {}): Promise<{ apiKey: string }> {
  return (await (await fetch(`${env.controlUrl}/org`, { method: "POST", body: JSON.stringify(body) })).json()) as { apiKey: string };
}
