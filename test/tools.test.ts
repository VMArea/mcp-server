// Tests the MCP tools end to end over an in-memory transport with a mocked SDK, plus the HTTP transport.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { NotFoundError } from "@vmarea/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Sdk, createMcpServer, runHttp } from "../src/index.js";

function mockSdk() {
  return {
    sandboxes: {
      create: vi.fn(async () => ({ id: "sb1", status: "running", previewUrlTemplate: "https://{port}-sb1.vmarea.app", hourlyRate: { currency: "USD", amount: "0.1" } })),
      list: vi.fn(async () => ({ data: [{ id: "sb1" }], nextCursor: null })),
      get: vi.fn(async () => ({ id: "sb1", metadata: { source: "mcp" }, previewUrlTemplate: "https://{port}-sb1.vmarea.app" })),
      exec: vi.fn(async () => ({ exitCode: 0, stdout: "4\n", stderr: "", truncated: false, durationMs: 3 })),
      writeFile: vi.fn(async () => undefined),
      readFile: vi.fn(async () => new TextEncoder().encode("hello")),
      listFiles: vi.fn(async () => ({ entries: [{ name: "a" }] })),
      ports: vi.fn(async () => ({ ports: [{ port: 8000, url: "u", public: true }] })),
      previewUrl: (s: { previewUrlTemplate: string }, p: number) => s.previewUrlTemplate.replace("{port}", String(p)),
      pause: vi.fn(async () => ({ id: "sb1", status: "paused" })),
      resume: vi.fn(async () => ({ id: "sb1", status: "running" })),
      kill: vi.fn(async () => undefined),
    },
    ci: { listJobs: vi.fn(async () => ({ data: [{ id: "j1" }], nextCursor: null })), usage: vi.fn(async () => ({ total: 1 })) },
    vms: {
      list: vi.fn(async () => ({ data: [{ id: "v1" }], nextCursor: null })),
      create: vi.fn(async () => ({ vm: { id: "v2" } })),
      start: vi.fn(async () => ({ vm: { id: "v1" } })),
      stop: vi.fn(async () => ({ vm: { id: "v1" } })),
      restart: vi.fn(async () => ({ vm: { id: "v1" } })),
    },
    billing: { account: vi.fn(async () => ({ available: { amountMinor: "500", currency: "USD" } })) },
  };
}

async function connect(sdk: ReturnType<typeof mockSdk>, allowAll = false) {
  const server = createMcpServer(sdk as unknown as Sdk, { allowAll });
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? "");

describe("tools", () => {
  it("lists all tools without supplier names", async () => {
    const c = await connect(mockSdk());
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["sandbox_create", "sandbox_exec", "vm_power", "account_balance", "ci_usage", "sandbox_preview_url"]));
    expect(JSON.stringify(tools)).not.toMatch(new RegExp(["prox" + "mox", "fire" + "cracker", "e2" + "b", "z" + "fs"].join("|"), "i"));
  });

  it("creates with safety defaults", async () => {
    const sdk = mockSdk();
    const c = await connect(sdk);
    await c.callTool({ name: "sandbox_create", arguments: { template: "python" } });
    expect(sdk.sandboxes.create).toHaveBeenCalledWith({ template: "python", timeoutSeconds: 600, metadata: { source: "mcp" } });
  });

  it("execs, writes and reads", async () => {
    const sdk = mockSdk();
    const c = await connect(sdk);
    expect(JSON.parse(text(await c.callTool({ name: "sandbox_exec", arguments: { id: "sb1", cmd: "echo 4" } }))).stdout).toBe("4\n");
    await c.callTool({ name: "sandbox_file_write", arguments: { id: "sb1", path: "/a", content: "x" } });
    expect(sdk.sandboxes.writeFile).toHaveBeenCalledWith("sb1", "/a", "x");
    expect(text(await c.callTool({ name: "sandbox_file_read", arguments: { id: "sb1", path: "/a" } }))).toBe("hello");
  });

  it("builds preview URLs", async () => {
    const c = await connect(mockSdk());
    expect(JSON.parse(text(await c.callTool({ name: "sandbox_preview_url", arguments: { id: "sb1", port: 8000 } }))).url).toBe("https://8000-sb1.vmarea.app");
  });

  it("refuses to kill foreign sandboxes unless allowed", async () => {
    const sdk = mockSdk();
    sdk.sandboxes.get.mockResolvedValue({ id: "sb9", metadata: { source: "other" }, previewUrlTemplate: "" });
    const r = await (await connect(sdk)).callTool({ name: "sandbox_kill", arguments: { id: "sb9" } });
    expect(r.isError).toBe(true);
    expect(sdk.sandboxes.kill).not.toHaveBeenCalled();
    await (await connect(sdk, true)).callTool({ name: "sandbox_kill", arguments: { id: "sb9" } });
    expect(sdk.sandboxes.kill).toHaveBeenCalledWith("sb9");
  });

  it("routes VM power actions and reads balance", async () => {
    const sdk = mockSdk();
    const c = await connect(sdk);
    await c.callTool({ name: "vm_power", arguments: { id: "v1", action: "restart" } });
    expect(sdk.vms.restart).toHaveBeenCalledWith("v1");
    expect(JSON.parse(text(await c.callTool({ name: "account_balance", arguments: {} }))).available.amountMinor).toBe("500");
  });

  it("returns SDK errors as tool errors", async () => {
    const sdk = mockSdk();
    sdk.sandboxes.exec.mockRejectedValue(new NotFoundError(404, { error: { code: "sandbox_not_found", message: "gone", requestId: "r1" } }));
    const r = await (await connect(sdk)).callTool({ name: "sandbox_exec", arguments: { id: "x", cmd: "ls" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("sandbox_not_found");
  });
});

describe("http transport", () => {
  let http: import("node:http").Server | undefined;
  afterEach(() => http?.close());

  it("serves tools at /mcp and rejects a missing key", async () => {
    http = await runHttp((auth) => {
      if (!auth) throw new Error("no key");
      return mockSdk() as unknown as Sdk;
    }, { port: 0 });
    const port = (http.address() as { port: number }).port;
    expect((await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST" })).status).toBe(401);
    const c = new Client({ name: "t", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: "Bearer k" } } }));
    expect(text(await c.callTool({ name: "account_balance", arguments: {} }))).toContain("500");
    await c.close();
  });
});
