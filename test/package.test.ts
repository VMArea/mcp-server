// The version reported to clients matches package.json, and the built CLI answers --version and --help.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = `${root}node_modules/.cache/cli-test`;

describe("package", () => {
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("keeps src/version.ts in step with package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });

  it("answers --version and --help without an API key", () => {
    execFileSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, "-p", "tsconfig.build.json", "--outDir", out], { cwd: root });
    const run = (flag: string) => spawnSync(process.execPath, [`${out}/cli.js`, flag], { encoding: "utf8", env: { ...process.env, VMAREA_API_KEY: "" }, timeout: 20_000 });
    for (const flag of ["--version", "-v"]) expect(run(flag)).toMatchObject({ status: 0, stdout: `${VERSION}\n` });
    expect(run("--help")).toMatchObject({ status: 0, stderr: expect.stringContaining("--version") as string });
    const start = spawnSync(process.execPath, [`${out}/cli.js`], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", VMAREA_API_KEY: "${VMAREA_API_KEY}" }, timeout: 20_000 });
    expect(start).toMatchObject({ status: 1, stderr: expect.stringContaining("VMAREA_API_KEY is not set") as string });
  }, 60_000);
});
