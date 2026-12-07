// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  run?: string;
};

const action = parse(readFileSync(new URL("../action.yml", import.meta.url), "utf8")) as {
  runs: { steps: Step[] };
};
const steps = action.runs.steps;
/** A GitHub Actions expression, such as `${{ runner.temp }}`. */
const expr = (inner: string) => `\${{ ${inner} }}`;
const index = (name: string) => steps.findIndex((step) => step.name === name);

describe("action.yml", () => {
  it("verifies the executable on every run, after the cache and the download, before it runs", () => {
    const verify = steps[index("Verify executable")];
    expect(verify).toBeDefined();
    expect(verify?.if).toBeUndefined();
    expect(verify?.run).toContain('install.sh" verify');
    expect(verify?.env?.JUSTSHIPPED_VERSION).toBe(expr("steps.resolve.outputs.tag"));
    expect(verify?.env?.JUSTSHIPPED_INSTALL_DIR).toBe(`${expr("runner.temp")}/justshipped-bin`);
    expect(index("Restore executable")).toBeLessThan(index("Verify executable"));
    expect(index("Download and verify executable")).toBeLessThan(index("Verify executable"));
    expect(index("Verify executable")).toBe(index("Run justshipped") - 1);
  });

  it("keys the cache on the expected checksum", () => {
    const restore = steps[index("Restore executable")];
    expect(restore?.with?.path).toBe(`${expr("runner.temp")}/justshipped-bin`);
    expect(restore?.with?.key).toContain(expr("steps.resolve.outputs.sha256"));
  });
});
