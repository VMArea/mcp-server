// Builds the client the tools use: @vmarea/sdk, plus the SSH key list that SDK 0.2 does not have yet. Also reads the API key from the environment.
import { APIConnectionError, type ClientOptions, DEFAULT_BASE_URL, type Schemas, VMArea, VMAreaError, errorFromResponse } from "@vmarea/sdk";
import type { Sdk } from "./tools.js";

export const KEY_MISSING =
  "VMAREA_API_KEY is not set. Create an API key at https://app.vmarea.com/api-keys, set it as VMAREA_API_KEY in the environment that starts this server, then restart the client. Do not paste the key into a chat.";

/** A client can pass "${VMAREA_API_KEY}" unexpanded when the variable is not set; that counts as missing. */
export function readKey(env: Record<string, string | undefined>): string | undefined {
  const key = env["VMAREA_API_KEY"];
  return key && !key.startsWith("${") ? key : undefined;
}

export function createSdk(options: ClientOptions & { apiKey: string }): Sdk {
  const baseUrl = (options.baseUrl ?? process.env["VMAREA_API_URL"] ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const sdk = new VMArea({ ...options, baseUrl });
  const doFetch = options.fetch ?? fetch;
  return {
    sandboxes: sdk.sandboxes,
    templates: sdk.templates,
    ci: sdk.ci,
    vms: sdk.vms,
    billing: sdk.billing,
    sshKeys: {
      async list() {
        let res: Response;
        let body: unknown;
        try {
          res = await doFetch(`${baseUrl}/ssh-keys`, { headers: { Accept: "application/json", Authorization: `Bearer ${options.apiKey}` }, redirect: "error", signal: AbortSignal.timeout(options.timeoutMs ?? 60_000) });
          body = await res.json().catch(() => undefined);
        } catch {
          throw new APIConnectionError("The request could not be completed: network error.");
        }
        if (!res.ok) throw errorFromResponse(res.status, body as never, res.headers);
        if (!Array.isArray(body)) throw new VMAreaError("The API returned a response that is not valid JSON.");
        return body as Schemas["SshKey"][];
      },
    },
  };
}
