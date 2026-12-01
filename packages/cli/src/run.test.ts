// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { run } from "./run";

describe("cli", () => {
  it("prints the version", () => {
    expect(run(["--version"])).toEqual({ code: 0, stdout: `${pkg.version}\n`, stderr: "" });
  });

  it("prints help with no args", () => {
    const result = run([]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Usage: justshipped <command>");
  });

  it("uses no color in CI or with NO_COLOR", () => {
    expect(run([], { isTTY: true, CI: "true" }).stdout).not.toContain("\u001b[");
    expect(run([], { isTTY: true, CI: "1" }).stdout).not.toContain("\u001b[");
    expect(run([], { isTTY: true, CI: "woodpecker" }).stdout).not.toContain("\u001b[");
    expect(run([], { isTTY: true, CI: "false" }).stdout).toContain("\u001b[");
    expect(run([], { isTTY: true, NO_COLOR: "1" }).stdout).not.toContain("\u001b[");
    expect(run([], { isTTY: true }).stdout).toContain("\u001b[");
  });

  it("fails on an unknown command", () => {
    const result = run(["nope"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Unknown command: nope");
  });
});
