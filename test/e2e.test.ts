// Real MCP client (the official client library) against the real server over stdio and streamable HTTP, with the real VMArea API code behind it.
import { type ChildProcess, spawn } from "node:child_process";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { VMArea } from "@vmarea/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runHttp } from "../src/server.js";
import { harnessEnv, newOrg, text } from "./helpers.js";

const env = harnessEnv();
const cli = resolve(import.meta.dirname, "../dist/cli.js");
const SENTINEL = "vma_live_";

describe.skipIf(!env)("over stdio", () => {
  let client: Client;
  let key: string;
  let stderr = "";

  beforeAll(async () => {
    key = (await newOrg(env!)).apiKey;
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli], env: { PATH: process.env["PATH"] ?? "", VMAREA_API_KEY: key, VMAREA_API_URL: env!.apiUrl }, stderr: "pipe" });
    transport.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
    client = new Client({ name: "e2e", version: "0" });
    await client.connect(transport);
  }, 30_000);
  afterAll(async () => client.close());

  it("lists tools and full lifecycle works against the real API", async () => {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(["sandbox_create", "sandbox_exec", "vm_create", "account_balance"]));
    const made = await client.callTool({ name: "sandbox_create", arguments: { timeoutSeconds: 300 } });
    expect(made.isError).toBeFalsy();
    const id = (made.structuredContent as { id: string }).id;
    const exec = await client.callTool({ name: "sandbox_exec", arguments: { id, cmd: "echo hi" } });
    expect(exec.structuredContent).toMatchObject({ exitCode: 0, stdout: "hi\n" });
    await client.callTool({ name: "sandbox_file_write", arguments: { id, path: "/tmp/a.txt", content: "héllo" } });
    expect((await client.callTool({ name: "sandbox_file_read", arguments: { id, path: "/tmp/a.txt" } })).structuredContent).toMatchObject({ content: "héllo" });
    expect((await client.callTool({ name: "sandbox_file_list", arguments: { id, path: "/tmp" } })).structuredContent).toHaveProperty("entries");
    expect((await client.callTool({ name: "sandbox_preview_url", arguments: { id, port: 3000 } })).structuredContent).toMatchObject({ port: 3000 });
    expect((await client.callTool({ name: "sandbox_pause", arguments: { id } })).structuredContent).toMatchObject({ status: expect.stringMatching(/paused|pausing/) });
    const blocked = await client.callTool({ name: "sandbox_exec", arguments: { id, cmd: "echo x" } });
    expect(blocked.isError).toBe(true);
    expect(text(blocked)).toContain("invalid_state");
    expect((await client.callTool({ name: "sandbox_resume", arguments: { id } })).structuredContent).toMatchObject({ status: "running" });
    expect((await client.callTool({ name: "sandbox_set_timeout", arguments: { id, timeoutSeconds: 900 } })).isError).toBeFalsy();
    expect(JSON.stringify((await client.callTool({ name: "sandbox_list", arguments: {} })).structuredContent)).toContain(id);
    const refused = await client.callTool({ name: "sandbox_kill", arguments: { id } });
    expect(refused.isError).toBe(true);
    expect((await client.callTool({ name: "sandbox_kill", arguments: { id, confirm: true } })).structuredContent).toMatchObject({ status: "killed" });
    expect((await client.callTool({ name: "account_balance", arguments: {} })).structuredContent).toMatchObject({ account: { currency: "USD" } });
  }, 30_000);

  it("orders a server only after approval and shows real catalogue data", async () => {
    const cat = (await client.callTool({ name: "vm_catalog", arguments: {} })).structuredContent as { plans: { code: string }[]; images: { id: string }[] };
    const args = { name: "mcp-1", planCode: cat.plans[0]!.code, location: "fra", imageId: cat.images[0]!.id };
    const no = await client.callTool({ name: "vm_create", arguments: args });
    expect(no.isError).toBe(true);
    const approved = await client.callTool({ name: "vm_create", arguments: { ...args, confirm: true, startNow: true } });
    expect(approved.isError).toBe(true);
    expect(text(approved)).toMatch(/SSH key/);
    const before = ((await client.callTool({ name: "vm_list", arguments: {} })).structuredContent as { servers: unknown[] }).servers.length;
    expect(before).toBe(0);
  });

  it("reports API errors as tool errors", async () => {
    const r = await client.callTool({ name: "sandbox_get", arguments: { id: "nope" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("sandbox_not_found");
  });

  it("never prints the API key on stdout results or stderr", async () => {
    const all = JSON.stringify([await client.callTool({ name: "sandbox_list", arguments: {} }), await client.callTool({ name: "sandbox_get", arguments: { id: "x" } }), (await client.listTools()).tools]);
    expect(all).not.toContain(key);
    expect(all).not.toContain(SENTINEL);
    expect(stderr).not.toContain(key);
  });
});

describe.skipIf(!env)("over streamable HTTP", () => {
  let server: import("node:http").Server;
  let base: string;
  let key: string;

  beforeAll(async () => {
    key = (await newOrg(env!)).apiKey;
    server = await runHttp((auth) => {
      const k = auth?.match(/^Bearer\s+(\S+)$/i)?.[1];
      if (!k) throw new Error("no key");
      return new VMArea({ apiKey: k, baseUrl: env!.apiUrl });
    }, { port: 0 });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
  });
  afterAll(() => server.close());

  const connect = async (k: string | undefined) => {
    const client = new Client({ name: "e2e-http", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: k ? { headers: { Authorization: `Bearer ${k}` } } : {} }));
    return client;
  };

  it("serves tools with the caller's own key", async () => {
    const c = await connect(key);
    const r = await c.callTool({ name: "sandbox_create", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect((await c.callTool({ name: "sandbox_list", arguments: {} })).structuredContent).toMatchObject({ sandboxes: [expect.objectContaining({ status: "running" })] });
    await c.close();
    const other = await connect((await newOrg(env!)).apiKey);
    expect((await other.callTool({ name: "sandbox_list", arguments: {} })).structuredContent).toMatchObject({ sandboxes: [] });
    await other.close();
  }, 30_000);

  it("rejects calls without a key, with a bad key as tool errors, and wrong methods", async () => {
    await expect(connect(undefined)).rejects.toThrow();
    const res = await fetch(base, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    expect(res.status).toBe(401);
    const bad = await connect("vma_live_" + "x".repeat(32));
    const r = await bad.callTool({ name: "sandbox_list", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("unauthenticated");
    await bad.close();
    expect((await fetch(base, { method: "GET" })).status).toBe(405);
    expect((await fetch(base, { method: "DELETE" })).status).toBe(405);
    expect((await fetch(base.replace("/mcp", "/other"), { method: "POST" })).status).toBe(404);
  });

  it("validates Origin and body size", async () => {
    const h = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` };
    expect((await fetch(base, { method: "POST", headers: { ...h, origin: "https://evil.example" }, body: "{}" })).status).toBe(403);
    expect((await fetch(base, { method: "POST", headers: h, body: "x".repeat(2 * 1024 * 1024) })).status).toBe(413);
    expect((await fetch(base, { method: "POST", headers: h, body: "{not json" })).status).toBe(400);
  });

  it("does not echo the key in any response", async () => {
    const res = await fetch(base, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(await res.text()).not.toContain(key);
    expect(JSON.stringify([...res.headers])).not.toContain(key);
  });
});

describe.skipIf(!env)("the CLI", () => {
  it("exits with a clear message and no key when VMAREA_API_KEY is missing", async () => {
    const p: ChildProcess = spawn(process.execPath, [cli], { env: { PATH: process.env["PATH"] ?? "" }, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr?.on("data", (d: Buffer) => (err += d.toString()));
    const code = await new Promise((r) => p.on("close", r));
    expect(code).toBe(1);
    expect(err).toContain("VMAREA_API_KEY is not set");
  });
});
