// SPDX-License-Identifier: Apache-2.0
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: workflow expressions, kept as written
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { workflowSources } from "./init-assets.generated";
import { withModelKey } from "./init-workflow-key";

interface Step {
  uses?: string;
  env?: unknown;
}

/** Every step of every job in a workflow file. */
function steps(text: string): Step[] {
  const workflow = parse(text) as { jobs: Record<string, { steps?: Step[] }> };
  return Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
}

describe("withModelKey", () => {
  for (const [name, source] of Object.entries(workflowSources)) {
    it(`leaves no empty env in the ${name} workflow when no key is passed`, () => {
      for (const key of [{ named: false }, { name: "NOT A NAME", named: true }]) {
        const { text } = withModelKey(source, key);
        expect(text).not.toContain("ANTHROPIC_API_KEY");
        for (const step of steps(text)) {
          if ("env" in step) expect(step.env).toBeTypeOf("object");
          expect(step.env).not.toBeNull();
        }
      }
    });
  }

  it("keeps an env that still holds other entries", () => {
    const source = [
      "jobs:",
      "  ship:",
      "    steps:",
      "      - uses: ./",
      "        env:",
      "          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}",
      "          GITHUB_TOKEN: ${{ github.token }}",
      "",
    ].join("\n");
    const { text } = withModelKey(source, { named: false });
    expect(steps(text)[0]?.env).toEqual({ GITHUB_TOKEN: "${{ github.token }}" });
  });

  it("keeps the env mapping with the key bound to the config's variable", () => {
    const source = workflowSources["tag-push"];
    const { text } = withModelKey(source, { name: "PEBBLE_MODEL_KEY", named: true });
    const step = steps(text).find((one) => one.uses?.startsWith("cwaits6/justshipped@"));
    expect(step?.env).toEqual({ PEBBLE_MODEL_KEY: "${{ secrets.PEBBLE_MODEL_KEY }}" });
  });
});
