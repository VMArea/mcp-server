// Registers the VMArea MCP tools (sandboxes, CI, servers, account balance) on an MCP server, using @vmarea/sdk.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { VMArea } from "@vmarea/sdk";
import { VMAreaError } from "@vmarea/sdk";
import { z } from "zod";

export interface ToolOptions {
  /** Allow kill on sandboxes this server did not create (VMAREA_MCP_ALLOW_ALL=1). */
  allowAll?: boolean;
}

/** The slice of the SDK the tools use; tests pass a mock of this. */
export type Sdk = Pick<VMArea, "sandboxes" | "ci" | "vms" | "billing">;

const MAX_READ_BYTES = 1024 * 1024;
const SOURCE_METADATA = { source: "mcp" };

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

function fail(e: unknown): ToolResult {
  const text =
    e instanceof VMAreaError
      ? `${e.code} (HTTP ${e.status}): ${e.message}${e.requestId ? ` [request ${e.requestId}]` : ""}`
      : e instanceof Error
        ? e.message
        : String(e);
  return { content: [{ type: "text", text }], isError: true };
}

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(e);
  }
}

export function registerTools(server: McpServer, sdk: Sdk, opts: ToolOptions = {}): void {
  const id = z.string().describe("Sandbox id");

  server.registerTool(
    "sandbox_create",
    {
      description: "Create an isolated sandbox for running code. Returns its id, status, preview URL pattern and hourly rate. Billed per second while running.",
      inputSchema: {
        template: z.string().optional().describe("Template name or id, default base"),
        vcpu: z.number().int().min(1).max(16).optional(),
        memoryMib: z.number().int().min(512).optional(),
        timeoutSeconds: z.number().int().min(1).optional().describe("Lifetime before the sandbox stops, default 600"),
      },
    },
    (a) =>
      run(async () => {
        const sb = await sdk.sandboxes.create({ ...a, timeoutSeconds: a.timeoutSeconds ?? 600, metadata: SOURCE_METADATA });
        return { id: sb.id, status: sb.status, previewUrlTemplate: sb.previewUrlTemplate, hourlyRate: sb.hourlyRate };
      }),
  );

  server.registerTool(
    "sandbox_list",
    {
      description: "List sandboxes in the account, optionally filtered by status (comma-separated).",
      inputSchema: { status: z.string().optional() },
    },
    (a) => run(async () => (await sdk.sandboxes.list(a.status ? { status: a.status } : {})).data),
  );

  server.registerTool(
    "sandbox_exec",
    {
      description: "Run a shell command in a running sandbox and return exit code, stdout, stderr and a truncated flag. Synchronous, up to 300 seconds.",
      inputSchema: {
        id,
        cmd: z.string(),
        cwd: z.string().optional(),
        timeoutSeconds: z.number().int().min(1).max(300).optional(),
      },
    },
    ({ id: sid, ...params }) => run(() => sdk.sandboxes.exec(sid, params)),
  );

  server.registerTool(
    "sandbox_file_write",
    {
      description: "Write a text file inside a sandbox, creating parent directories.",
      inputSchema: { id, path: z.string().describe("Absolute path"), content: z.string() },
    },
    (a) =>
      run(async () => {
        await sdk.sandboxes.writeFile(a.id, a.path, a.content);
        return { ok: true };
      }),
  );

  server.registerTool(
    "sandbox_file_read",
    {
      description: "Read a text file from a sandbox (up to 1 MiB).",
      inputSchema: { id, path: z.string().describe("Absolute path") },
    },
    (a) =>
      run(async () => {
        const bytes = await sdk.sandboxes.readFile(a.id, a.path);
        if (bytes.byteLength > MAX_READ_BYTES) throw new Error(`File is ${bytes.byteLength} bytes; the limit is ${MAX_READ_BYTES}. Read part of it with sandbox_exec.`);
        return new TextDecoder().decode(bytes);
      }),
  );

  server.registerTool(
    "sandbox_file_list",
    {
      description: "List a directory inside a sandbox.",
      inputSchema: { id, path: z.string(), depth: z.number().int().min(1).max(3).optional() },
    },
    (a) => run(async () => (await sdk.sandboxes.listFiles(a.id, a.path, a.depth)).entries),
  );

  server.registerTool(
    "sandbox_preview_url",
    {
      description: "List the open ports of a sandbox with their public preview URLs, or build the URL for one port.",
      inputSchema: { id, port: z.number().int().min(1).max(65535).optional() },
    },
    (a) =>
      run(async () => {
        if (a.port === undefined) return (await sdk.sandboxes.ports(a.id)).ports;
        return { port: a.port, url: sdk.sandboxes.previewUrl(await sdk.sandboxes.get(a.id), a.port) };
      }),
  );

  server.registerTool("sandbox_pause", { description: "Pause a sandbox. Memory and disk are kept; compute billing stops.", inputSchema: { id } }, (a) =>
    run(async () => {
      const s = await sdk.sandboxes.pause(a.id);
      return { id: s.id, status: s.status };
    }),
  );

  server.registerTool("sandbox_resume", { description: "Resume a paused sandbox.", inputSchema: { id } }, (a) =>
    run(async () => {
      const s = await sdk.sandboxes.resume(a.id);
      return { id: s.id, status: s.status };
    }),
  );

  server.registerTool(
    "sandbox_kill",
    {
      description: "Kill a sandbox permanently. Only sandboxes created through this server can be killed unless the operator allows all.",
      inputSchema: { id },
    },
    (a) =>
      run(async () => {
        if (!opts.allowAll) {
          const s = await sdk.sandboxes.get(a.id);
          if (s.metadata?.["source"] !== "mcp") throw new Error("Refusing to kill a sandbox that was not created through this server. Set VMAREA_MCP_ALLOW_ALL=1 to allow.");
        }
        await sdk.sandboxes.kill(a.id);
        return { id: a.id, status: "killed" };
      }),
  );

  server.registerTool(
    "ci_jobs_list",
    {
      description: "List recent CI jobs, running jobs first.",
      inputSchema: { status: z.string().optional(), repository: z.string().optional().describe("owner/name"), limit: z.number().int().min(1).max(100).optional() },
    },
    (a) => run(async () => (await sdk.ci.listJobs(a)).data),
  );

  server.registerTool(
    "ci_usage",
    {
      description: "Get CI usage and cost for a period.",
      inputSchema: { from: z.string().optional(), to: z.string().optional(), groupBy: z.enum(["day", "size", "repository"]).optional() },
    },
    (a) => run(() => sdk.ci.usage(a)),
  );

  server.registerTool(
    "vm_list",
    {
      description: "List cloud servers.",
      inputSchema: { status: z.string().optional(), location: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
    },
    (a) => run(async () => (await sdk.vms.list(a)).data),
  );

  server.registerTool(
    "vm_create",
    {
      description: "Create a cloud server. Charges the first month from the balance or the default card.",
      inputSchema: {
        name: z.string().max(63),
        planCode: z.string(),
        location: z.string(),
        imageId: z.string(),
        sshKeyIds: z.array(z.string()).optional(),
        hostname: z.string().optional(),
      },
    },
    (a) => run(() => sdk.vms.create(a)),
  );

  server.registerTool(
    "vm_power",
    {
      description: "Start, stop or restart a cloud server.",
      inputSchema: { id: z.string().describe("Server id"), action: z.enum(["start", "stop", "restart"]) },
    },
    (a) => run(() => sdk.vms[a.action](a.id)),
  );

  server.registerTool(
    "account_balance",
    { description: "Read the account balance, burn rate and balance state. Read-only.", inputSchema: {} },
    () => run(() => sdk.billing.account()),
  );
}
