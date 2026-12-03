// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { run } from "./run";

describe("cli", () => {
  it("prints the version", async () => {
    expect(await run(["--version"])).toEqual({ code: 0, stdout: `${pkg.version}\n`, stderr: "" });
  });

  it("prints help with no args", async () => {
    const result = await run([]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage: justshipped <command>");
  });

  it("uses no color in CI or with NO_COLOR", async () => {
    expect((await run([], { isTTY: true, CI: "true" })).stdout).not.toContain("\u001b[");
    expect((await run([], { isTTY: true, CI: "1" })).stdout).not.toContain("\u001b[");
    expect((await run([], { isTTY: true, CI: "woodpecker" })).stdout).not.toContain("\u001b[");
    expect((await run([], { isTTY: true, CI: "false" })).stdout).toContain("\u001b[");
    expect((await run([], { isTTY: true, NO_COLOR: "1" })).stdout).not.toContain("\u001b[");
    expect((await run([], { isTTY: true })).stdout).toContain("\u001b[");
  });

  it("fails on an unknown command", async () => {
    const result = await run(["nope"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Unknown command: nope");
  });

  it.each(["constructor", "toString", "__proto__"])(
    "treats %s as an unknown command, not an object property",
    async (name) => {
      const result = await run([name]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(`Unknown command: ${name}`);
    },
  );
});
