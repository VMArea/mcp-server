// Real MCP client over stdio against the control-plane browser stack (real API, database and billing; stub sandbox engine). Needs VMAREA_STACK_ENV, written by the sdks repository's integration/browser-stack.sh.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { text } from "./helpers.js";

const file = process.env["VMAREA_STACK_ENV"];
const env = file ? (JSON.parse(readFileSync(file, "utf8")) as { apiUrl: string; apiKey: string }) : undefined;
const cli = resolve(import.meta.dirname, "../dist/cli.js");

describe.skipIf(!env)("over stdio against the browser stack", () => {
  let client: Client;

  beforeAll(async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli], env: { PATH: process.env["PATH"] ?? "", VMAREA_API_KEY: env!.apiKey, VMAREA_API_URL: env!.apiUrl }, stderr: "pipe" });
    client = new Client({ name: "stack", version: "0" });
    await client.connect(transport);
  }, 30_000);
  afterAll(async () => client.close());

  it("creates, pauses, resumes without a body, runs a command and kills a sandbox", async () => {
    const made = await client.callTool({ name: "sandbox_create", arguments: { timeoutSeconds: 300 } });
    expect(made.isError).toBeFalsy();
    const id = (made.structuredContent as { id: string }).id;
    expect((await client.callTool({ name: "sandbox_pause", arguments: { id } })).structuredContent).toMatchObject({ status: expect.stringMatching(/paused|pausing/) });
    expect((await client.callTool({ name: "sandbox_resume", arguments: { id } })).structuredContent).toMatchObject({ status: "running" });
    expect((await client.callTool({ name: "sandbox_exec", arguments: { id, cmd: "echo hi" } })).structuredContent).toMatchObject({ exitCode: 0, stdout: "hi\n" });
    expect((await client.callTool({ name: "sandbox_kill", arguments: { id, confirm: true } })).structuredContent).toMatchObject({ status: "killed" });
  });

  it("reads the balance and the server catalogue", async () => {
    expect((await client.callTool({ name: "account_balance", arguments: {} })).structuredContent).toMatchObject({ account: { currency: "USD" } });
    const cat = await client.callTool({ name: "vm_catalog", arguments: {} });
    expect(cat.isError, text(cat)).toBeFalsy();
    expect((cat.structuredContent as { plans: unknown[] }).plans.length).toBeGreaterThan(0);
  });
});
