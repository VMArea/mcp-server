// The key from the environment, the SSH key list and order codes over HTTP, where every request builds a new server.
import { type AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, vi } from "vitest";
import { createSdk, readKey } from "../src/sdk.js";
import { runHttp } from "../src/server.js";
import type { Sdk } from "../src/tools.js";
import { connect, text } from "./helpers.js";

const KEY = "vma_live_" + "k".repeat(32);

describe("the key", () => {
  it("comes from VMAREA_API_KEY, and an unexpanded reference is no key", () => {
    expect(readKey({ VMAREA_API_KEY: "a" })).toBe("a");
    for (const value of [undefined, "", "${VMAREA_API_KEY}", "${env:VMAREA_API_KEY}"]) expect(readKey({ VMAREA_API_KEY: value })).toBeUndefined();
  });
});

describe("ssh_key_list", () => {
  const client = (answer: Response | Error) => {
    const doFetch = vi.fn<typeof fetch>().mockImplementation(() => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)));
    return { doFetch, sdk: createSdk({ apiKey: KEY, baseUrl: "https://api.example.com/v1/", fetch: doFetch }) };
  };

  it("reads GET /ssh-keys with the key and returns ids and fingerprints, also in read-only mode", async () => {
    const { doFetch, sdk } = client(Response.json([{ id: "k1", name: "laptop", fingerprint: "SHA256:x", isDefault: true, publicKey: "ssh-ed25519 AAAA ana@laptop", createdAt: "2026-12-21T09:30:00Z" }]));
    const { client: c } = await connect(sdk, { readOnly: true });
    const r = await c.callTool({ name: "ssh_key_list", arguments: {} });
    expect(r.structuredContent).toEqual({ sshKeys: [{ id: "k1", name: "laptop", fingerprint: "SHA256:x", isDefault: true }] });
    expect(doFetch.mock.calls[0]![0]).toBe("https://api.example.com/v1/ssh-keys");
    expect(doFetch.mock.calls[0]![1]!.headers).toMatchObject({ Authorization: `Bearer ${KEY}` });
  });

  it.each([
    [Response.json({ error: { code: "insufficient_scope", message: "No.", requestId: "req_1" } }, { status: 403 }), "insufficient_scope (HTTP 403): No. [request req_1]"],
    [Response.json({ error: { code: "unauthenticated", message: "No key." } }, { status: 401 }), "https://app.vmarea.com/api-keys"],
    [new Error(`connect failed ${KEY}`), "network error"],
  ])("reports a failure without the key (%#)", async (answer, expected) => {
    const { client: c } = await connect(client(answer).sdk);
    const r = await c.callTool({ name: "ssh_key_list", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(expected);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });
});

describe("orders over HTTP", () => {
  it("accept a code from an earlier request, once, and only with the same key", async () => {
    const create = vi.fn().mockResolvedValue({ vm: { id: "vm1" }, action: { id: "a1" } });
    const sdk = {
      vms: {
        create,
        plans: vi.fn().mockResolvedValue([{ code: "vm.nano", vcpu: 1, memoryMib: 1024, diskGb: 25, price: { currency: "USD", amountMinor: "400" }, locations: [{ code: "de-germany", available: true }] }]),
        images: vi.fn().mockResolvedValue([{ id: "img", name: "Debian 13", version: "13" }]),
      },
      billing: { status: vi.fn().mockResolvedValue({}) },
    } as unknown as Sdk;
    const http = await runHttp(() => sdk, { port: 0 });
    const url = new URL(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`);
    const open = async (key: string) => {
      const c = new Client({ name: "http", version: "0" });
      await c.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
      return (args: object = {}) => c.callTool({ name: "vm_create", arguments: { name: "web", planCode: "vm.nano", location: "de-germany", imageId: "img", ...args } });
    };
    try {
      const mine = await open("one");
      const other = await open("two");
      const quote = text(await mine());
      expect(quote).toContain("image Debian 13, location");
      const approvalCode = /approvalCode: "(\w{6})"/.exec(quote)![1]!;
      expect((await other({ confirm: true, approvalCode })).isError).toBe(true);
      expect((await mine({ confirm: true, approvalCode })).isError).toBeFalsy();
      expect((await mine({ confirm: true, approvalCode })).isError).toBe(true);
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      http.close();
    }
  });
});
