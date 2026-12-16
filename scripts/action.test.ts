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
  inputs: Record<string, { default?: string }>;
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

  it("builds and uploads the launch kit only when asked, with the upload action pinned by sha", () => {
    expect(action.inputs["launch-kit"]?.default).toBe("false");
    const run = steps[index("Run justshipped")];
    expect(run?.env?.JUSTSHIPPED_LAUNCH_KIT).toBe(expr("inputs.launch-kit"));
    const build = steps[index("Build launch kit")];
    const upload = steps[index("Upload launch kit")];
    expect(build?.if).toBe("inputs.launch-kit == 'true'");
    expect(upload?.if).toBe("inputs.launch-kit == 'true'");
    expect(index("Run justshipped")).toBeLessThan(index("Build launch kit"));
    expect(index("Build launch kit")).toBe(index("Upload launch kit") - 1);
    // Inputs reach the script through env only.
    expect(build?.run).not.toContain("${{");
    expect(build?.run).toContain('kit $JUSTSHIPPED_KIT_ARGS --out "$JUSTSHIPPED_KIT_DIR"');
    expect(build?.env?.JUSTSHIPPED_KIT_DIR).toBe(`${expr("runner.temp")}/justshipped-launch-kit`);
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(upload?.with?.path).toBe(build?.env?.JUSTSHIPPED_KIT_DIR);
    expect(upload?.with?.["if-no-files-found"]).toBe("error");
  });
});
