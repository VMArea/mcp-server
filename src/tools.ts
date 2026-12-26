// Registers the VMArea MCP tools (sandboxes, CI, servers, account balance) on an MCP server, using @vmarea/sdk.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ConsentRequiredError, type Money, type Schemas, type VMArea, VMAreaError } from "@vmarea/sdk";
import { z } from "zod";
import { Approvals } from "./approvals.js";

export interface ToolOptions {
  /** Allow kill on sandboxes this server did not create (VMAREA_MCP_ALLOW_ALL=1). */
  allowAll?: boolean;
  /** Register only tools that read (VMAREA_MCP_READ_ONLY=1). */
  readOnly?: boolean;
  /** Order codes waiting for the person's answer. HTTP mode shares one store between requests, because every request builds a new server. */
  approvals?: Approvals;
  /** Who is calling, as a hash. An order code works only for the caller that got it. */
  caller?: string;
}

/** The slice of the SDK the tools use; tests pass a mock of this. */
export type Sdk = Pick<VMArea, "sandboxes" | "templates" | "ci" | "vms" | "billing"> & {
  /** Without it, ssh_key_list is not offered. `createSdk` sets it. */
  sshKeys?: { list(): Promise<Schemas["SshKey"][]> };
};

const MAX_READ_BYTES = 1024 * 1024;
const MAX_TEXT_CHARS = 100_000;
const ASK_TIMEOUT_MS = 10 * 60_000;
const LOCATIONS = "de-germany (Frankfurt) or united-states-ny (New York)";
const KEYS_URL = "https://app.vmarea.com/api-keys";
const SOURCE_METADATA = { source: "mcp" };
/** The text the person agrees to and its version; a new version from the API needs a new release with the new text. */
const START_NOW = { wordingVersion: "start-now-2027-01", sentence: "Start now. If I cancel within 14 days, I pay for the days used." };
const START_NOW_MEANING = "The person ordering agrees that the service starts now and that they pay for the days used if they cancel within 14 days";
const START_NOW_NEEDED = `Nothing was ordered or charged. A personal account must agree before the server starts. Ask the person: "${START_NOW.sentence}" (${START_NOW_MEANING}). If they agree, call again with startNow: true. Never set it without their answer.`;

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [k: string]: unknown;
};

function clip(text: string): string {
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n[output cut at ${MAX_TEXT_CHARS} characters]` : text;
}

/** A successful result: structured content for clients that read it, the same JSON as text for the model. */
const ok = (value: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: clip(JSON.stringify(value, null, 2)) }], structuredContent: value });

const HINTS: Record<string, string> = {
  insufficient_balance: "The balance is too low. Ask the user to add funds in the dashboard.",
  spend_cap_reached: "A spend cap is reached. Ask the user to raise the cap.",
  concurrency_limit_reached: "Too many sandboxes are running. Kill or pause one first.",
  invalid_state: "The resource is not in a state that allows this. Read its status and try again.",
  card_verification_required: "The user must verify a payment card or settle a payment in the dashboard first.",
  identity_check_required: "The user must finish the identity check in the dashboard before new paid resources start.",
  quota_exceeded: "An account limit is reached. Free something or ask the user to request a higher limit.",
  unauthenticated: `The key in VMAREA_API_KEY is missing, wrong or revoked. Ask the user to create one at ${KEYS_URL}, set it in the environment and restart this server. The key must not go into the chat.`,
  insufficient_scope: `The API key lacks a permission for this tool. Ask the user to create a key with it at ${KEYS_URL}.`,
  payment_required: "Nothing was created. Ask the user to add funds in the dashboard, then try again.",
  plan_unavailable: "Use a plan code and a location code from vm_catalog.",
  image_unavailable: "Use an image id from vm_catalog.",
  location_full: "Ask the user about the other location or another plan.",
  rate_limited: "Wait a moment and try again.",
};

/** Tool execution errors go back to the model as text: stable code, the API's message and the request id. Nothing else, so no key or header can appear. */
export function fail(e: unknown): ToolResult {
  let text: string;
  if (e instanceof ConsentRequiredError && e.reason === "start_now") {
    text = e.wordingVersion === START_NOW.wordingVersion ? START_NOW_NEEDED : "Nothing was ordered or charged. The text to agree to has changed: update @vmarea/mcp, or order in the dashboard.";
  } else if (e instanceof VMAreaError) {
    const status = "status" in e ? ` (HTTP ${String((e as { status: unknown }).status)})` : "";
    const code = "code" in e ? String((e as { code: unknown }).code) : "error";
    const rid = "requestId" in e && (e as { requestId?: string }).requestId ? ` [request ${(e as { requestId: string }).requestId}]` : "";
    const hint = HINTS[code] ? ` ${HINTS[code]}` : "";
    text = `${code}${status}: ${e.message}${rid}${hint}`;
  } else if (e instanceof UserError) {
    text = e.message;
  } else {
    text = "Unexpected error in the VMArea MCP server.";
    process.stderr.write(`vmarea-mcp: unexpected ${e instanceof Error ? e.name : typeof e}\n`);
  }
  return { content: [{ type: "text", text }], isError: true };
}

/** An error whose message is written for the model and safe to show. */
export class UserError extends Error {}

/** Minor units as a decimal amount, for example "9.00 USD". */
export function formatMoney({ amountMinor, currency }: Money): string {
  const digits = String(amountMinor).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)} ${currency}`;
}

async function run(fn: () => Promise<Record<string, unknown>>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (e) {
    return fail(e);
  }
}

const RO = { readOnlyHint: true, openWorldHint: false } as const;

export function registerTools(server: McpServer, sdk: Sdk, opts: ToolOptions = {}): void {
  const id = z.string().min(1).max(64).describe("Sandbox id");
  const vmId = z.string().min(1).max(64).describe("Server id");
  const path = z.string().min(1).max(4096).describe("Absolute path inside the sandbox");
  const confirm = z.boolean().optional().describe("Only for clients that cannot show a question: true after the user has agreed. Ignored when the client can ask the user itself");
  const writable = !opts.readOnly;

  const approvals = opts.approvals ?? new Approvals();
  const canAsk = (): boolean => Boolean(server.server.getClientCapabilities()?.elicitation?.form);

  /** Shows the question to the person through the client. Anything but a clear yes stops the action, also when the question cannot be delivered. */
  async function ask(what: string, signal: AbortSignal): Promise<ToolResult | null> {
    let approved: boolean;
    try {
      const res = await server.server.elicitInput(
        {
          message: `${what}\nAllow this?`,
          requestedSchema: { type: "object", properties: { approve: { type: "boolean", title: "Approve", description: what } }, required: ["approve"] },
        },
        { signal, timeout: ASK_TIMEOUT_MS },
      );
      approved = res.action === "accept" && res.content?.["approve"] === true;
    } catch {
      return fail(new UserError("Nothing was done: the question to the user got no answer. Tell the user, and try again only if they ask. confirm: true does not replace the question in this client."));
    }
    return approved ? null : fail(new UserError("Nothing was done: the user did not approve this action. Do not retry unless they ask."));
  }

  /** Returns an error result to stop, or null to go on. `confirm: true` counts only when the client cannot ask the person. */
  async function confirmed(given: boolean | undefined, what: string, signal: AbortSignal): Promise<ToolResult | null> {
    if (canAsk()) return ask(what, signal);
    if (given === true) return null;
    return fail(new UserError(`This needs the user's approval: ${what} Ask the user, then call again with confirm: true.`));
  }

  // Reads

  server.registerTool(
    "sandbox_list",
    {
      title: "List sandboxes",
      description: "List sandboxes in the account, optionally filtered by status (running, paused, killed...). Read-only.",
      inputSchema: { status: z.string().max(100).optional(), limit: z.number().int().min(1).max(100).optional() },
      outputSchema: { sandboxes: z.array(z.record(z.string(), z.unknown())) },
      annotations: { title: "List sandboxes", ...RO },
    },
    (a) => run(async () => ({ sandboxes: (await sdk.sandboxes.list({ ...(a.status ? { status: a.status } : {}), ...(a.limit ? { limit: a.limit } : {}) })).data })),
  );

  server.registerTool(
    "sandbox_get",
    {
      title: "Get a sandbox",
      description: "Read one sandbox: status, size, end time, hourly rate and accrued cost. Read-only.",
      inputSchema: { id },
      outputSchema: { sandbox: z.record(z.string(), z.unknown()) },
      annotations: { title: "Get a sandbox", ...RO },
    },
    (a) => run(async () => ({ sandbox: await sdk.sandboxes.get(a.id) })),
  );

  server.registerTool(
    "template_list",
    {
      title: "List sandbox templates",
      description: "List the templates a sandbox can start from. Read-only.",
      inputSchema: {},
      outputSchema: { templates: z.array(z.record(z.string(), z.unknown())) },
      annotations: { title: "List sandbox templates", ...RO },
    },
    () => run(async () => ({ templates: await sdk.templates.list() })),
  );

  server.registerTool(
    "sandbox_file_read",
    {
      title: "Read a sandbox file",
      description: "Read a UTF-8 text file from a running sandbox (up to 1 MiB). Read-only.",
      inputSchema: { id, path },
      outputSchema: { path: z.string(), content: z.string() },
      annotations: { title: "Read a sandbox file", ...RO },
    },
    (a) =>
      run(async () => {
        const bytes = await sdk.sandboxes.readFile(a.id, a.path);
        if (bytes.byteLength > MAX_READ_BYTES) throw new UserError(`The file is ${bytes.byteLength} bytes; the limit is ${MAX_READ_BYTES}. Read part of it with sandbox_exec.`);
        try {
          return { path: a.path, content: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
        } catch {
          throw new UserError(`The file is binary (${bytes.byteLength} bytes). Use sandbox_exec to inspect it, for example with base64 or xxd.`);
        }
      }),
  );

  server.registerTool(
    "sandbox_file_list",
    {
      title: "List a sandbox directory",
      description: "List a directory inside a running sandbox. Read-only.",
      inputSchema: { id, path, depth: z.number().int().min(1).max(3).optional() },
      outputSchema: { entries: z.array(z.record(z.string(), z.unknown())) },
      annotations: { title: "List a sandbox directory", ...RO },
    },
    (a) => run(async () => ({ entries: await sdk.sandboxes.listFiles(a.id, a.path, a.depth) })),
  );

  server.registerTool(
    "sandbox_preview_url",
    {
      title: "Sandbox preview URLs",
      description: "List the open ports of a sandbox with their preview URLs, or build the URL for one port. Read-only.",
      inputSchema: { id, port: z.number().int().min(1).max(65535).optional() },
      outputSchema: { ports: z.array(z.record(z.string(), z.unknown())).optional(), port: z.number().optional(), url: z.string().optional() },
      annotations: { title: "Sandbox preview URLs", ...RO },
    },
    (a) =>
      run(async () => {
        if (a.port === undefined) return { ports: await sdk.sandboxes.ports(a.id) };
        return { port: a.port, url: sdk.sandboxes.previewUrl(await sdk.sandboxes.get(a.id), a.port) };
      }),
  );

  server.registerTool(
    "ci_jobs_list",
    {
      title: "List CI jobs",
      description: "List recent CI jobs. Read-only.",
      inputSchema: { status: z.string().max(50).optional(), repository: z.string().max(200).optional().describe("owner/name"), limit: z.number().int().min(1).max(100).optional() },
      outputSchema: { jobs: z.array(z.record(z.string(), z.unknown())) },
      annotations: { title: "List CI jobs", ...RO },
    },
    (a) => run(async () => ({ jobs: (await sdk.ci.listJobs(a)).data })),
  );

  server.registerTool(
    "ci_usage",
    {
      title: "CI usage",
      description: "CI usage and cost for a period. Read-only.",
      inputSchema: { from: z.string().max(40).optional(), to: z.string().max(40).optional(), groupBy: z.enum(["day", "size", "repository"]).optional() },
      outputSchema: { usage: z.record(z.string(), z.unknown()) },
      annotations: { title: "CI usage", ...RO },
    },
    (a) => run(async () => ({ usage: await sdk.ci.usage(a) })),
  );

  server.registerTool(
    "vm_list",
    {
      title: "List cloud servers",
      description: "List cloud servers. Read-only.",
      inputSchema: { status: z.string().max(50).optional(), location: z.string().max(50).optional().describe(LOCATIONS), limit: z.number().int().min(1).max(100).optional() },
      outputSchema: { servers: z.array(z.record(z.string(), z.unknown())) },
      annotations: { title: "List cloud servers", ...RO },
    },
    (a) => run(async () => ({ servers: (await sdk.vms.list(a)).data })),
  );

  server.registerTool(
    "vm_get",
    {
      title: "Get a cloud server",
      description: "Read one cloud server: status, plan, addresses, price and renewal date. Read-only.",
      inputSchema: { id: vmId },
      outputSchema: { server: z.record(z.string(), z.unknown()) },
      annotations: { title: "Get a cloud server", ...RO },
    },
    (a) => run(async () => ({ server: await sdk.vms.get(a.id) })),
  );

  server.registerTool(
    "vm_catalog",
    {
      title: "Cloud server catalogue",
      description: `List the plans with prices, the images and the locations for vm_create. Location codes are ${LOCATIONS}. Read-only.`,
      inputSchema: {},
      outputSchema: { plans: z.array(z.record(z.string(), z.unknown())), images: z.array(z.record(z.string(), z.unknown())), locations: z.array(z.record(z.string(), z.unknown())) },
      annotations: { title: "Cloud server catalogue", ...RO },
    },
    () => run(async () => ({ plans: await sdk.vms.plans(), images: await sdk.vms.images(), locations: await sdk.vms.locations() })),
  );

  const { sshKeys } = sdk;
  if (sshKeys) {
    server.registerTool(
      "ssh_key_list",
      {
        title: "List SSH keys",
        description: "List the SSH keys saved in the account: id, name and fingerprint. vm_create takes the ids in sshKeyIds. Read-only.",
        inputSchema: {},
        outputSchema: { sshKeys: z.array(z.record(z.string(), z.unknown())) },
        annotations: { title: "List SSH keys", ...RO },
      },
      () => run(async () => ({ sshKeys: (await sshKeys.list()).map(({ id, name, fingerprint, isDefault }) => ({ id, name, fingerprint, isDefault })) })),
    );
  }

  server.registerTool(
    "account_balance",
    {
      title: "Account balance",
      description: "Read the account balance, burn rate and balance state. Read-only.",
      inputSchema: {},
      outputSchema: { account: z.record(z.string(), z.unknown()) },
      annotations: { title: "Account balance", ...RO },
    },
    () => run(async () => ({ account: await sdk.billing.account() })),
  );

  if (!writable) return;

  // Actions

  server.registerTool(
    "sandbox_create",
    {
      title: "Create a sandbox",
      description: "Create an isolated sandbox for running code. Billed per second while it runs; it stops after timeoutSeconds (default 600). Returns id, status, preview URL pattern and hourly rate.",
      inputSchema: {
        template: z.string().max(100).optional().describe("Template name or id, default base"),
        vcpu: z.number().int().min(1).max(16).optional(),
        memoryMib: z.number().int().min(512).optional(),
        timeoutSeconds: z.number().int().min(1).max(86_400).optional().describe("Lifetime before the sandbox stops, default 600"),
      },
      outputSchema: { id: z.string(), status: z.string(), previewUrlTemplate: z.string(), hourlyRate: z.record(z.string(), z.unknown()) },
      annotations: { title: "Create a sandbox", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (a) =>
      run(async () => {
        const sb = await sdk.sandboxes.create({ ...a, timeoutSeconds: a.timeoutSeconds ?? 600, metadata: SOURCE_METADATA });
        return { id: sb.id, status: sb.status, previewUrlTemplate: sb.previewUrlTemplate, hourlyRate: sb.hourlyRate };
      }),
  );

  server.registerTool(
    "sandbox_exec",
    {
      title: "Run a command in a sandbox",
      description: "Run a shell command in a running sandbox and return exit code, stdout, stderr and a truncated flag. Synchronous, up to 300 seconds; exit code 124 means it hit its timeout. The command can change anything inside the sandbox and may use the network.",
      inputSchema: { id, cmd: z.string().min(1).max(65_536), cwd: z.string().max(4096).optional(), timeoutSeconds: z.number().int().min(1).max(300).optional() },
      outputSchema: { exitCode: z.number(), stdout: z.string(), stderr: z.string(), truncated: z.boolean(), durationMs: z.number() },
      annotations: { title: "Run a command in a sandbox", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ id: sid, ...params }) => run(async () => ({ ...(await sdk.sandboxes.exec(sid, params)) })),
  );

  server.registerTool(
    "sandbox_file_write",
    {
      title: "Write a sandbox file",
      description: "Write a UTF-8 text file inside a running sandbox, creating parent directories and replacing an existing file. Up to 1 MiB.",
      inputSchema: { id, path, content: z.string().max(MAX_READ_BYTES) },
      outputSchema: { ok: z.boolean() },
      annotations: { title: "Write a sandbox file", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (a) =>
      run(async () => {
        await sdk.sandboxes.writeFile(a.id, a.path, a.content);
        return { ok: true };
      }),
  );

  server.registerTool(
    "sandbox_set_timeout",
    {
      title: "Change a sandbox's lifetime",
      description: "Set how long a running sandbox lives from now. A longer lifetime costs more.",
      inputSchema: { id, timeoutSeconds: z.number().int().min(1).max(86_400) },
      outputSchema: { id: z.string(), status: z.string(), endsAt: z.string().nullable() },
      annotations: { title: "Change a sandbox's lifetime", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (a) =>
      run(async () => {
        const s = await sdk.sandboxes.setTimeout(a.id, a.timeoutSeconds);
        return { id: s.id, status: s.status, endsAt: s.endsAt ?? null };
      }),
  );

  server.registerTool(
    "sandbox_pause",
    {
      title: "Pause a sandbox",
      description: "Pause a sandbox. Memory and disk are kept; compute billing stops. The status is pausing until the snapshot is taken, then paused.",
      inputSchema: { id },
      outputSchema: { id: z.string(), status: z.string() },
      annotations: { title: "Pause a sandbox", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (a) =>
      run(async () => {
        const s = await sdk.sandboxes.pause(a.id);
        return { id: s.id, status: s.status };
      }),
  );

  server.registerTool(
    "sandbox_resume",
    {
      title: "Resume a sandbox",
      description: "Resume a paused sandbox. Compute billing starts again. It keeps its previous lifetime unless you pass timeoutSeconds.",
      inputSchema: { id, timeoutSeconds: z.number().int().min(1).max(86_400).optional() },
      outputSchema: { id: z.string(), status: z.string() },
      annotations: { title: "Resume a sandbox", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (a) =>
      run(async () => {
        const s = await sdk.sandboxes.resume(a.id, a.timeoutSeconds ? { timeoutSeconds: a.timeoutSeconds } : {});
        return { id: s.id, status: s.status };
      }),
  );

  server.registerTool(
    "sandbox_kill",
    {
      title: "Kill a sandbox",
      description: "Kill a sandbox and delete its files for good. Needs the user's approval. Only sandboxes created through this server can be killed unless the operator allows all.",
      inputSchema: { id, confirm },
      outputSchema: { id: z.string(), status: z.string() },
      annotations: { title: "Kill a sandbox", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (a, { signal }) => {
      try {
        const s = await sdk.sandboxes.get(a.id);
        if (!opts.allowAll && s.metadata?.["source"] !== "mcp") {
          return fail(new UserError("Refusing to kill a sandbox that was not created through this server. The operator can set VMAREA_MCP_ALLOW_ALL=1 to allow it."));
        }
        const stop = await confirmed(a.confirm, `Kill sandbox ${a.id} (${s.status}) and delete its files permanently.`, signal);
        if (stop) return stop;
        await sdk.sandboxes.kill(a.id);
        return ok({ id: a.id, status: "killed" });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "vm_create",
    {
      title: "Create a cloud server",
      description: `Order a cloud server. This charges the first billing period from the balance and renews it until cancelled. Needs the user's approval: the client asks the user, or, if it cannot, the first call orders nothing and returns the exact plan, location, price and an approvalCode. Show these to the user, and only after a clear yes call again with the same values, confirm: true and that code. On a personal account, first ask the person whether they agree to this: "${START_NOW.sentence}" (${START_NOW_MEANING}). Set startNow to true only after they agreed; business accounts leave it out. Use vm_catalog for plan codes and image ids. The location is ${LOCATIONS}. This tool orders Linux servers, with at least one id from ssh_key_list in sshKeyIds. If the list is empty, the user adds a key at https://app.vmarea.com/cloud-vms/ssh-keys. Windows servers are ordered in the dashboard.`,
      inputSchema: {
        name: z.string().min(1).max(63),
        planCode: z.string().min(1).max(64),
        location: z.string().min(1).max(64).describe(LOCATIONS),
        imageId: z.string().min(1).max(64),
        sshKeyIds: z.array(z.string().max(64)).max(20).optional(),
        hostname: z.string().max(253).optional(),
        startNow: z.boolean().optional().describe(`Personal accounts: true only when the person agreed. ${START_NOW_MEANING}.`),
        confirm,
        approvalCode: z.string().max(20).optional().describe("The code from the first call. Only for clients that cannot show a question, together with confirm: true"),
      },
      outputSchema: { server: z.record(z.string(), z.unknown()), action: z.record(z.string(), z.unknown()) },
      annotations: { title: "Create a cloud server", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ confirm: given, approvalCode, startNow, ...params }, { signal }) => {
      try {
        // An API without this field, or a key that cannot read it, leaves the decision to the order itself.
        const consent = await sdk.billing.status().then((s) => s.startNow, () => undefined);
        if (consent?.applies && !startNow) return fail(new UserError(START_NOW_NEEDED));
        const [plans, images] = await Promise.all([sdk.vms.plans(), sdk.vms.images()]);
        const plan = plans.find((p) => p.code === params.planCode);
        if (!plan) return fail(new UserError(`Nothing was ordered. There is no plan "${params.planCode}". Use a plan code from vm_catalog.`));
        const places = plan.locations.filter((l) => l.available).map((l) => l.code);
        if (!places.includes(params.location)) {
          return fail(new UserError(`Nothing was ordered. Plan ${plan.code} is not available in "${params.location}". Available now: ${places.join(", ") || "nowhere"}.`));
        }
        const image = images.find((i) => i.id === params.imageId);
        if (!image) return fail(new UserError(`Nothing was ordered. There is no image with the id "${params.imageId}". Use an image id from vm_catalog.`));
        const price = formatMoney(plan.price);
        const what = `Order cloud server "${params.name}": plan ${plan.code} (${plan.vcpu} vCPU, ${plan.memoryMib} MiB memory, ${plan.diskGb} GB disk), image ${image.version && !image.name.includes(image.version) ? `${image.name} ${image.version}` : image.name}, location ${params.location}, ${price} per month. The first month is charged now and it renews every month until cancelled.${startNow ? ` You agree: "${START_NOW.sentence}"` : ""}`;
        if (canAsk()) {
          const stop = await ask(what, signal);
          if (stop) return stop;
        } else {
          const { name, planCode, location, imageId, sshKeyIds, hostname } = params;
          const details = JSON.stringify([opts.caller ?? "", name, planCode, location, imageId, sshKeyIds ?? [], hostname ?? null, startNow === true, price]);
          const accepted = approvalCode !== undefined && approvals.redeem(details, approvalCode) && given === true;
          if (!accepted) {
            const why = approvalCode === undefined ? "" : "The code was not accepted: it is wrong, older than 10 minutes, already used, or something in the order or its price changed. ";
            return fail(new UserError(`Nothing was ordered. ${why}This needs the user's approval: ${what} Show the user the plan, the location and the price, and wait for a clear yes. Then call again with the same values, confirm: true and approvalCode: "${approvals.issue(details)}". The code works once, for 10 minutes.`));
          }
        }
        const out = await sdk.vms.create({ ...params, ...(startNow ? { startNow: { wordingVersion: START_NOW.wordingVersion } } : {}) });
        return ok({ server: out.vm, action: out.action });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "vm_power",
    {
      title: "Start, stop or restart a cloud server",
      description: "Start, stop or restart a cloud server. Stop and restart interrupt running work and need the user's approval; start does not.",
      inputSchema: { id: vmId, action: z.enum(["start", "stop", "restart"]), confirm },
      outputSchema: { server: z.record(z.string(), z.unknown()), action: z.record(z.string(), z.unknown()) },
      annotations: { title: "Start, stop or restart a cloud server", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async (a, { signal }) => {
      try {
        if (a.action !== "start") {
          const stop = await confirmed(a.confirm, `${a.action === "stop" ? "Stop" : "Restart"} cloud server ${a.id}. Running work is interrupted.`, signal);
          if (stop) return stop;
        }
        const out = await sdk.vms[a.action](a.id);
        return ok({ server: out.vm, action: out.action });
      } catch (e) {
        return fail(e);
      }
    },
  );
}
