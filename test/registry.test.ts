// server.json (the MCP registry entry) is valid against the pinned registry schema and agrees with package.json and the code.
import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import addFormatsModule from "ajv-formats";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const server = JSON.parse(read("../server.json")) as {
  $schema: string;
  name: string;
  version: string;
  packages: Array<{ identifier: string; version: string; environmentVariables: Array<{ name: string }> }>;
};
const pkg = JSON.parse(read("../package.json")) as { name: string; version: string; mcpName: string };
const schema = JSON.parse(read("./server.schema.json")) as { $id: string };

describe("server.json", () => {
  it("matches the registry schema it names", () => {
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormatsModule.default(ajv);
    const validate = ajv.compile(schema);
    validate(server);
    expect(validate.errors ?? []).toEqual([]);
    expect(server.$schema).toBe(schema.$id);
  });
  it("names this package at this version", () => {
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.packages.map((p) => [p.identifier, p.version])).toEqual([[pkg.name, pkg.version]]);
  });
  it("lists only variables the server reads", () => {
    const source = ["cli.ts", "server.ts", "tools.ts", "index.ts"].map((f) => read(`../src/${f}`)).join("");
    for (const { name } of server.packages[0]!.environmentVariables) expect(source).toContain(name);
  });
});
