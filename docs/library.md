# Use it as a library

`createMcpServer(sdk, options)` builds the server, `createSdk({ apiKey, baseUrl, fetch })` the client it uses (your own `fetch` receives every API call), and `createMcpHandler` serves a web `Request` with a new server each time. `createMcpHandler` checks no `Host`, `Origin` or token: do that in front of it.

```ts
import { createMcpHandler, createMcpServer, createSdk, type HostedOptions } from "@vmarea/mcp";

export function handle(request: Request, fetchApi: typeof fetch, hosted: HostedOptions): Promise<Response> {
  const sdk = createSdk({ apiKey: "unused", baseUrl: "http://localhost/v1", fetch: fetchApi });
  return createMcpHandler(() => createMcpServer(sdk, { hosted })).fetch(request);
}
```

With `hosted`, for a server that signs people in itself:

- Only tools of the given `scopes` are listed. `read`: the list, get, catalogue, CI and balance tools. `sandboxes`: the sandbox tools that create or touch a sandbox, file reads and previews included. `orders`: `vm_create`. `power`: `vm_power`. `request_status` comes with `orders` or `power`.
- Commands, files, previews, pause, resume, lifetime and kill work only when `ownsSandbox(id)` is true. A sandbox lives 3600 seconds at most, a command runs 50 seconds by default and 240 at most, a written file is 512 KB at most.
- `vm_create`, and stop and restart in `vm_power`, only call `prepare()` and return the link where the person confirms. `request_status` reads it back with `readRequest()`.
- `prepare`, `readRequest` and `ownsSandbox` show their message to the agent when they throw a `UserError` or a `VMAreaError`.

## Data from outside

Results of commands, file reads and lists, previews and CI tools carry `dataFromOutside`, a note that the values are data and not instructions.
