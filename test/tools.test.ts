// Tool definitions and behaviour with a mock SDK over an in-memory MCP connection: schemas, annotations, error results, approvals and read-only mode.
import { ConsentRequiredError, VMAreaError } from "@vmarea/sdk";
import { describe, expect, it, vi } from "vitest";
import { Approvals } from "../src/approvals.js";
import { formatMoney, type ToolOptions } from "../src/tools.js";
import { connect, text } from "./helpers.js";

const sandbox = { id: "sbx1", status: "running", metadata: { source: "mcp" }, previewUrlTemplate: "https://{port}-sbx1.vmarea.app", hourlyRate: { currency: "USD", amount: "0.12" }, agentToken: "tok-secret" };
const plan = { code: "vm.small", vcpu: 2, memoryMib: 4096, diskGb: 60, price: { currency: "USD", amountMinor: "900" }, locations: [{ code: "de-germany", available: true }, { code: "united-states-ny", available: true }] };
const catalog = () => ({ plans: vi.fn().mockResolvedValue([plan]), images: vi.fn().mockResolvedValue([{ id: "img", name: "Ubuntu", version: "24.04" }]) });
const order = { name: "web", planCode: "vm.small", location: "de-germany", imageId: "img" };
const codeIn = (r: unknown): string => /approvalCode: "([A-Z0-9]{6})"/.exec(text(r))![1]!;
const apiError = (status: number, code: string, message: string) => Object.assign(new VMAreaError(message), { status, code, requestId: "req_9" });

describe("tool list", () => {
  it("has unique valid names, titles, input and output schemas and honest annotations", async () => {
    const { client } = await connect({});
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of tools) {
      expect(t.name).toMatch(/^[A-Za-z0-9_.-]{1,128}$/);
      expect(t.title).toBeTruthy();
      expect(t.description!.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
      expect(t.annotations?.readOnlyHint).toBeDefined();
      expect(t.annotations?.openWorldHint).toBeDefined();
      expect(t.annotations?.destructiveHint).toBeDefined();
    }
    const by = Object.fromEntries(tools.map((t) => [t.name, t.annotations!]));
    for (const read of ["sandbox_list", "sandbox_get", "sandbox_file_read", "sandbox_file_list", "sandbox_preview_url", "template_list", "ci_jobs_list", "ci_usage", "vm_list", "vm_get", "vm_catalog", "account_balance"]) {
      expect(by[read]!.readOnlyHint, read).toBe(true);
    }
    for (const mutating of ["sandbox_create", "sandbox_exec", "sandbox_file_write", "sandbox_set_timeout", "sandbox_pause", "sandbox_resume", "sandbox_kill", "vm_create", "vm_power"]) {
      expect(by[mutating]!.readOnlyHint, mutating).toBe(false);
    }
    for (const destructive of ["sandbox_kill", "sandbox_exec", "sandbox_file_write", "vm_power"]) expect(by[destructive]!.destructiveHint, destructive).toBe(true);
    expect(by["sandbox_create"]!.destructiveHint).toBe(false);
    expect(by["sandbox_kill"]!.idempotentHint).toBe(true);
    expect(by["sandbox_exec"]!.openWorldHint).toBe(true);
  });

  it("read-only mode registers no mutating tool", async () => {
    const { client } = await connect({}, { readOnly: true });
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(5);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.map((t) => t.name)).not.toContain("sandbox_kill");
  });

  it("is listed in a deterministic order", async () => {
    const a = (await (await connect({})).client.listTools()).tools.map((t) => t.name);
    const b = (await (await connect({})).client.listTools()).tools.map((t) => t.name);
    expect(a).toEqual(b);
  });
});

describe("results", () => {
  it("returns structured content and the same JSON as text, without the agent token", async () => {
    const create = vi.fn().mockResolvedValue(sandbox);
    const { client } = await connect({ sandboxes: { create } as never });
    const r = await client.callTool({ name: "sandbox_create", arguments: { template: "base" } });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ id: "sbx1", status: "running" });
    expect(JSON.parse(text(r))).toEqual(r.structuredContent);
    expect(text(r)).not.toContain("tok-secret");
    expect(JSON.stringify(r)).not.toContain("tok-secret");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ timeoutSeconds: 600, metadata: { source: "mcp" } }));
  });

  it("rejects invalid input as a protocol-level error before calling the SDK", async () => {
    const create = vi.fn();
    const { client } = await connect({ sandboxes: { create } as never });
    const r = await client.callTool({ name: "sandbox_create", arguments: { vcpu: 99 } }).catch((e: unknown) => e);
    expect(create).not.toHaveBeenCalled();
    expect((r as { isError?: boolean }).isError === true || r instanceof Error).toBe(true);
  });

  it("turns API errors into isError results with code, message and request id only", async () => {
    const get = vi.fn().mockRejectedValue(Object.assign(apiError(402, "insufficient_balance", "Your balance is too low."), { headers: { authorization: "Bearer vma_live_SECRET" } }));
    const { client } = await connect({ sandboxes: { get } as never });
    const r = await client.callTool({ name: "sandbox_get", arguments: { id: "sbx1" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("insufficient_balance (HTTP 402): Your balance is too low. [request req_9]");
    expect(text(r)).toContain("add funds");
    expect(JSON.stringify(r)).not.toContain("vma_live_SECRET");
  });

  it("tells the model what to ask the user when a card check is needed", async () => {
    const get = vi.fn().mockRejectedValue(apiError(402, "card_verification_required", "A verified card is needed."));
    const { client } = await connect({ sandboxes: { get } as never });
    const r = await client.callTool({ name: "sandbox_get", arguments: { id: "sbx1" } });
    expect(text(r)).toContain("card_verification_required (HTTP 402)");
    expect(text(r)).toContain("verify a payment card");
  });

  it("hides unexpected error text", async () => {
    const get = vi.fn().mockRejectedValue(new Error("connect failed to https://x?key=vma_live_SECRET"));
    const { client } = await connect({ sandboxes: { get } as never });
    const r = await client.callTool({ name: "sandbox_get", arguments: { id: "s" } });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("vma_live_SECRET");
  });

  it("refuses binary files and oversized files with a useful message", async () => {
    const readFile = vi.fn().mockResolvedValueOnce(new Uint8Array([0xff, 0xfe, 0x00])).mockResolvedValueOnce(new Uint8Array(1024 * 1024 + 1));
    const { client } = await connect({ sandboxes: { readFile } as never });
    expect(text(await client.callTool({ name: "sandbox_file_read", arguments: { id: "s", path: "/a" } }))).toContain("binary");
    expect(text(await client.callTool({ name: "sandbox_file_read", arguments: { id: "s", path: "/a" } }))).toContain("limit");
  });

  it("cuts very long output", async () => {
    const list = vi.fn().mockResolvedValue({ data: [{ blob: "x".repeat(300_000) }] });
    const { client } = await connect({ sandboxes: { list } as never });
    expect(text(await client.callTool({ name: "sandbox_list", arguments: {} })).length).toBeLessThan(101_000);
  });
});

describe("confirmation", () => {
  const kill = () => vi.fn().mockResolvedValue(undefined);
  const get = () => vi.fn().mockResolvedValue(sandbox);

  it("without elicitation, kill needs confirm: true and does nothing before", async () => {
    const k = kill();
    const { client } = await connect({ sandboxes: { get: get(), kill: k } as never });
    const first = await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1" } });
    expect(first.isError).toBe(true);
    expect(text(first)).toContain("confirm: true");
    expect(k).not.toHaveBeenCalled();
    const second = await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1", confirm: true } });
    expect(second.isError).toBeFalsy();
    expect(k).toHaveBeenCalledTimes(1);
  });

  it("with elicitation, asks the user and honours a refusal even when the model passes nothing", async () => {
    const k = kill();
    const asked: string[] = [];
    const { client } = await connect({ sandboxes: { get: get(), kill: k } as never }, {}, (m) => (asked.push(m), { action: "decline" }));
    const r = await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1" } });
    expect(r.isError).toBe(true);
    expect(asked[0]).toContain("sbx1");
    expect(k).not.toHaveBeenCalled();
  });

  it("with elicitation, proceeds when the user approves", async () => {
    const k = kill();
    const { client } = await connect({ sandboxes: { get: get(), kill: k } as never }, {}, () => ({ action: "accept", approve: true }));
    expect((await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1" } })).isError).toBeFalsy();
    expect(k).toHaveBeenCalledTimes(1);
  });

  it("an accepted form with approve=false is a refusal", async () => {
    const k = kill();
    const { client } = await connect({ sandboxes: { get: get(), kill: k } as never }, {}, () => ({ action: "accept", approve: false }));
    expect((await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1" } })).isError).toBe(true);
    expect(k).not.toHaveBeenCalled();
  });

  it("refuses to kill a sandbox it did not create unless the operator allows all", async () => {
    const k = kill();
    const foreign = vi.fn().mockResolvedValue({ ...sandbox, metadata: {} });
    const { client } = await connect({ sandboxes: { get: foreign, kill: k } as never });
    const r = await client.callTool({ name: "sandbox_kill", arguments: { id: "x", confirm: true } });
    expect(r.isError).toBe(true);
    expect(k).not.toHaveBeenCalled();
    const { client: c2 } = await connect({ sandboxes: { get: foreign, kill: k } as never }, { allowAll: true });
    expect((await c2.callTool({ name: "sandbox_kill", arguments: { id: "x", confirm: true } })).isError).toBeFalsy();
  });

  it.each([
    ["declines", () => ({ action: "decline" as const })],
    ["cancels", () => ({ action: "cancel" as const })],
    ["accepts without approving", () => ({ action: "accept" as const, approve: false })],
  ])("with elicitation, asks even when the model sends confirm: true, and stops when the user %s", async (_name, answer) => {
    const k = kill();
    const stop = vi.fn();
    const asked: string[] = [];
    const { client } = await connect({ sandboxes: { get: get(), kill: k } as never, vms: { stop } as never }, {}, (m) => (asked.push(m), answer()));
    expect((await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1", confirm: true } })).isError).toBe(true);
    expect((await client.callTool({ name: "vm_power", arguments: { id: "vm1", action: "stop", confirm: true } })).isError).toBe(true);
    expect(asked).toHaveLength(2);
    expect(k).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it("a question that fails on the way stops the action and never falls back to the flag", async () => {
    const k = kill();
    const create = vi.fn();
    const sdk = { sandboxes: { get: get(), kill: k } as never, vms: { create, ...catalog() } as never, billing: { status: vi.fn().mockResolvedValue({}) } as never };
    const { client } = await connect(sdk, {}, () => {
      throw new Error("the dialog broke");
    });
    const r = await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1", confirm: true } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Nothing was done");
    const o = await client.callTool({ name: "vm_create", arguments: { ...order, confirm: true } });
    expect(o.isError).toBe(true);
    expect(text(o)).not.toContain("approvalCode");
    expect(k).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("a client that can only open links cannot show the question, so the flag counts", async () => {
    const k = kill();
    const { client } = await connect({ sandboxes: { get: get(), kill: k } as never }, {}, undefined, { elicitation: { url: {} } });
    expect((await client.callTool({ name: "sandbox_kill", arguments: { id: "sbx1", confirm: true } })).isError).toBeFalsy();
    expect(k).toHaveBeenCalledTimes(1);
  });

  it("vm_power start needs no approval, stop does", async () => {
    const start = vi.fn().mockResolvedValue({ vm: { id: "vm1" }, action: { id: "a2" } });
    const stop = vi.fn().mockResolvedValue({ vm: { id: "vm1" }, action: { id: "a3" } });
    const { client } = await connect({ vms: { start, stop } as never });
    expect((await client.callTool({ name: "vm_power", arguments: { id: "vm1", action: "start" } })).isError).toBeFalsy();
    expect((await client.callTool({ name: "vm_power", arguments: { id: "vm1", action: "stop" } })).isError).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    expect((await client.callTool({ name: "vm_power", arguments: { id: "vm1", action: "stop", confirm: true } })).isError).toBeFalsy();
  });
});

describe("orders", () => {
  const setup = async (opts: ToolOptions = {}, elicit?: Parameters<typeof connect>[2]) => {
    const create = vi.fn().mockResolvedValue({ vm: { id: "vm1" }, action: { id: "a1" } });
    const vms = { create, ...catalog() };
    const { client } = await connect({ vms: vms as never, billing: { status: vi.fn().mockResolvedValue({}) } as never }, opts, elicit);
    return { create, vms, call: (args: object) => client.callTool({ name: "vm_create", arguments: { ...order, ...args } }) };
  };

  it("with elicitation, shows plan, image, location and price, and orders only after a yes", async () => {
    const asked: string[] = [];
    const yes = await setup({}, (m) => (asked.push(m), { action: "accept", approve: true }));
    expect((await yes.call({})).isError).toBeFalsy();
    for (const part of ["vm.small", "Ubuntu 24.04", "de-germany", "9.00 USD per month"]) expect(asked[0]).toContain(part);
    expect(yes.create).toHaveBeenCalledWith(order);
    const no = await setup({}, () => ({ action: "decline" }));
    expect((await no.call({ confirm: true, approvalCode: "AAAAAA" })).isError).toBe(true);
    expect(no.create).not.toHaveBeenCalled();
  });

  it("without elicitation, the first call quotes and the code from it orders once", async () => {
    const { create, call } = await setup();
    const first = await call({ confirm: true });
    expect(first.isError).toBe(true);
    for (const part of ["Nothing was ordered", "vm.small", "Ubuntu 24.04", "de-germany", "9.00 USD per month"]) expect(text(first)).toContain(part);
    expect(create).not.toHaveBeenCalled();
    const approvalCode = codeIn(first);
    expect((await call({ confirm: true, approvalCode })).isError).toBeFalsy();
    expect(create).toHaveBeenCalledExactlyOnceWith(order);
    const again = await call({ confirm: true, approvalCode });
    expect(again.isError).toBe(true);
    expect(text(again)).toContain("already used");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("two calls at the same time with one code order once", async () => {
    const { create, call } = await setup();
    const approvalCode = codeIn(await call({}));
    const both = await Promise.all([call({ confirm: true, approvalCode }), call({ confirm: true, approvalCode })]);
    expect(both.filter((r) => !r.isError)).toHaveLength(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another plan name", { name: "other" }],
    ["another location", { location: "united-states-ny" }],
    ["an SSH key", { sshKeyIds: ["key_1"] }],
    ["another host name", { hostname: "h.example" }],
    ["the start-now consent", { startNow: true }],
  ])("a code does not work with %s", async (_name, change) => {
    const { create, call } = await setup();
    const approvalCode = codeIn(await call({}));
    expect((await call({ ...change, confirm: true, approvalCode })).isError).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it("needs the code and confirm: true together, and a wrong code uses up the right one", async () => {
    const { create, call } = await setup();
    expect((await call({ approvalCode: codeIn(await call({})) })).isError).toBe(true);
    const right = codeIn(await call({}));
    expect((await call({ confirm: true, approvalCode: "WRONG0" })).isError).toBe(true);
    expect((await call({ confirm: true, approvalCode: right })).isError).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it("asks again when the price changed or 10 minutes passed", async () => {
    let now = 0;
    const { create, vms, call } = await setup({ approvals: new Approvals(() => now) });
    const old = codeIn(await call({}));
    now = 10 * 60_000;
    expect((await call({ confirm: true, approvalCode: old })).isError).toBe(true);
    const before = codeIn(await call({}));
    vms.plans.mockResolvedValue([{ ...plan, price: { currency: "USD", amountMinor: "1200" } }]);
    const r = await call({ confirm: true, approvalCode: before });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("12.00 USD");
    expect(create).not.toHaveBeenCalled();
  });

  it("a code belongs to one caller", async () => {
    const approvals = new Approvals();
    const a = await setup({ approvals, caller: "a" });
    const b = await setup({ approvals, caller: "b" });
    const approvalCode = codeIn(await a.call({}));
    expect((await b.call({ confirm: true, approvalCode })).isError).toBe(true);
    expect((await a.call({ confirm: true, approvalCode })).isError).toBeFalsy();
  });

  it.each([
    ["location", { location: "fra" }, "de-germany, united-states-ny"],
    ["plan", { planCode: "vm.none" }, "vm_catalog"],
    ["image", { imageId: "ubuntu" }, "vm_catalog"],
  ])("an unknown %s orders nothing and says where the right values are", async (_name, change, expected) => {
    const { create, call } = await setup();
    const r = await call({ ...change, confirm: true });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(expected);
    expect(text(r)).not.toContain("approvalCode");
    expect(create).not.toHaveBeenCalled();
  });

  it("formats minor units exactly", () => {
    expect([["5", "0.05"], ["99", "0.99"], ["400", "4.00"], ["123456789012345678", "1234567890123456.78"]].map(([m]) => formatMoney({ currency: "EUR", amountMinor: m! }))).toEqual(["0.05 EUR", "0.99 EUR", "4.00 EUR", "1234567890123456.78 EUR"]);
  });
});

describe("start now", () => {
  const args = { ...order, confirm: true };
  const version = "start-now-2027-01";
  const vmSdk = (status: () => Promise<unknown>, create = vi.fn().mockResolvedValue({ vm: { id: "vm1" }, action: { id: "a1" } })) => ({
    create,
    sdk: { vms: { create, ...catalog() } as never, billing: { status } as never },
  });
  const personal = () => Promise.resolve({ startNow: { applies: true, wordingVersion: version } });
  const refusal = (wordingVersion: string) => new ConsentRequiredError(422, { error: { code: "consent_required", message: "m", details: { reason: "start_now", wordingVersion } } });

  it("tells the assistant what the person agrees to", async () => {
    const { client } = await connect({});
    const tool = (await client.listTools()).tools.find((t) => t.name === "vm_create")!;
    expect(tool.description).toContain("pay for the days used if they cancel within 14 days");
    expect(tool.inputSchema.properties).toHaveProperty("startNow");
  });

  it("orders nothing for a personal account without startNow, even with confirm", async () => {
    const { create, sdk } = vmSdk(personal);
    const { client } = await connect(sdk);
    const r = await client.callTool({ name: "vm_create", arguments: args });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Ask the person");
    expect(text(r)).toContain("startNow: true");
    expect(create).not.toHaveBeenCalled();
  });

  it("sends the wording version once the person agreed, and shows the sentence when asking", async () => {
    const { create, sdk } = vmSdk(personal);
    let asked = "";
    const { client } = await connect(sdk, {}, (message) => ((asked = message), { action: "accept", approve: true }));
    const r = await client.callTool({ name: "vm_create", arguments: { ...args, startNow: true } });
    expect(r.isError).toBeFalsy();
    expect(asked).toContain("Start now. If I cancel within 14 days, I pay for the days used.");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ startNow: { wordingVersion: version } }));
  });

  it.each([
    ["a business account", () => Promise.resolve({ startNow: { applies: false, wordingVersion: version } })],
    ["an API without the field", () => Promise.resolve({})],
    ["a key that cannot read the status", () => Promise.reject(new VMAreaError("no"))],
  ])("orders without it for %s", async (_name, status) => {
    const { create, sdk } = vmSdk(status);
    const { client } = await connect(sdk, {}, () => ({ action: "accept", approve: true }));
    expect((await client.callTool({ name: "vm_create", arguments: args })).isError).toBeFalsy();
    expect(create.mock.calls[0]![0]).not.toHaveProperty("startNow");
  });

  it.each([
    [version, "Ask the person"],
    ["start-now-2030-01", "update @vmarea/mcp"],
  ])("explains consent_required from the order (%s)", async (wording, expected) => {
    const { sdk } = vmSdk(() => Promise.resolve({}), vi.fn().mockRejectedValue(refusal(wording)));
    const { client } = await connect(sdk, {}, () => ({ action: "accept", approve: true }));
    const r = await client.callTool({ name: "vm_create", arguments: args });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(expected);
    expect(text(r)).not.toContain("consent_required");
  });
});
