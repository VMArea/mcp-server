// Old (2025) and new (2026-07-28) clients against the local server over stdio and streamable HTTP, with a person's approval in both.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client as V1Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as V1Stdio } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runHttp } from "../src/server.js";
import type { Sdk } from "../src/tools.js";
import { text } from "./helpers.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = `${root}node_modules/.cache/stdio-test`;
const env = { PATH: process.env["PATH"] ?? "", VMAREA_API_KEY: "vma_live_" + "x".repeat(32), VMAREA_API_URL: "http://127.0.0.1:1/v1" };
const modern = { versionNegotiation: { mode: { pin: "2026-07-28" as const } } };

describe("over stdio", () => {
  beforeAll(() => {
    execFileSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, "-p", "tsconfig.build.json", "--outDir", out], { cwd: root });
  }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));
  const params = { command: process.execPath, args: [`${out}/cli.js`], env };

  it("serves a v1 client", async () => {
    const client = new V1Client({ name: "old", version: "0" });
    await client.connect(new V1Stdio(params));
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("vm_create");
    await client.close();
  });

  it.each([["2025-11-25", {}], ["2026-07-28", modern]])("serves protocol %s", async (version, options) => {
    const client = new Client({ name: "new", version: "0" }, options);
    await client.connect(new StdioClientTransport(params));
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("vm_create");
    await client.close();
  });
});

describe("over HTTP with a 2026-07-28 client", () => {
  const stop = vi.fn().mockResolvedValue({ vm: { id: "vm1" }, action: { id: "a" } });
  let server: Awaited<ReturnType<typeof runHttp>>;
  beforeAll(async () => {
    server = await runHttp(() => ({ vms: { stop } }) as unknown as Sdk, { port: 0 });
  });
  afterAll(() => server.close());

  const open = async (approve?: boolean) => {
    const asked: string[] = [];
    const client = new Client({ name: "new", version: "0" }, { ...modern, capabilities: approve === undefined ? {} : { elicitation: {} } });
    if (approve !== undefined) {
      client.setRequestHandler("elicitation/create", (req) => {
        asked.push(req.params.message);
        return { action: "accept", content: { approve } };
      });
    }
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`), { requestInit: { headers: { Authorization: "Bearer k" } } }));
    return { asked, call: (args: object = {}) => client.callTool({ name: "vm_power", arguments: { id: "vm1", action: "stop", ...args } }) };
  };

  it("asks the person and ignores confirm: true", async () => {
    stop.mockClear();
    const no = await open(false);
    const refused = await no.call({ confirm: true });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("did not approve");
    expect(no.asked[0]).toContain("vm1");
    expect(stop).not.toHaveBeenCalled();
    const yes = await open(true);
    expect((await yes.call()).isError).toBeFalsy();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("counts confirm: true for a client that cannot ask", async () => {
    stop.mockClear();
    const { call } = await open();
    expect((await call()).isError).toBe(true);
    expect((await call({ confirm: true })).isError).toBeFalsy();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
