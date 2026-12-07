// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

const text = readFileSync(new URL("../templates/gitlab/justshipped.yml", import.meta.url), "utf8");
const docs = parseAllDocuments(text);

type Input = { default?: unknown; description?: unknown; regex?: unknown };
type Job = {
  stage: string;
  image: { name: string; entrypoint: string[] };
  variables: Record<string, unknown>;
  script: string[];
  artifacts: { paths: string[]; exclude: string[] };
};

describe("GitLab CI/CD component", () => {
  it("is a spec document followed by a job document, with no YAML errors", () => {
    expect(docs).toHaveLength(2);
    for (const doc of docs) expect(doc.errors).toEqual([]);
  });

  const spec = docs[0]?.toJS() as { spec: { inputs: Record<string, Input> } };
  const jobs = docs[1]?.toJS() as Record<string, Job>;

  it("declares args, image_version and stage, each with a string default", () => {
    expect(Object.keys(spec)).toEqual(["spec"]);
    expect(Object.keys(spec.spec)).toEqual(["inputs"]);
    expect(Object.keys(spec.spec.inputs).sort()).toEqual(["args", "image_version", "stage"]);
    for (const input of Object.values(spec.spec.inputs)) {
      expect(typeof input.default).toBe("string");
      expect(typeof input.description).toBe("string");
    }
    expect(spec.spec.inputs.args?.default).toBe("generate");
  });

  it("refuses shell metacharacters in the inputs placed in the script or the image name", () => {
    for (const name of ["args", "image_version"]) {
      const input = spec.spec.inputs[name] as Input;
      expect(typeof input.regex).toBe("string");
      const re = new RegExp(input.regex as string);
      expect(re.test(input.default as string)).toBe(true);
      for (const bad of [
        "x; id",
        "x && id",
        "x | id",
        "$(id)",
        "`id`",
        "x\nid",
        "'x'",
        '"x"',
        "x > y",
        "*",
      ]) {
        expect(re.test(bad)).toBe(false);
      }
    }
    const args = new RegExp(spec.spec.inputs.args?.regex as string);
    expect(args.test("generate --dry-run --no-ai --range=v1.2.0..v1.3.0")).toBe(true);
    const tag = new RegExp(spec.spec.inputs.image_version?.regex as string);
    expect(tag.test("1.2.3")).toBe(true);
  });

  it("only refers to inputs it declares", () => {
    const used = [...text.matchAll(/\$\[\[\s*inputs\.([A-Za-z0-9_]+)\s*\]\]/g)].map((m) => m[1]);
    expect([...new Set(used)].sort()).toEqual(Object.keys(spec.spec.inputs).sort());
    // Any other `$[[` would be an interpolation GitLab rejects or a typo.
    expect(text.match(/\$\[\[/g)).toHaveLength(used.length);
  });

  it("defines one job that runs the image and keeps the bundle", () => {
    expect(Object.keys(jobs)).toEqual(["justshipped"]);
    const job = jobs.justshipped as Job;
    expect(job.stage).toBe("$[[ inputs.stage ]]");
    expect(job.image.name).toBe("ghcr.io/cwaits6/justshipped:$[[ inputs.image_version ]]");
    expect(job.image.entrypoint).toEqual([""]);
    expect(job.script).toEqual(["justshipped $[[ inputs.args ]]"]);
    expect(job.artifacts.paths).toEqual(["releases/"]);
    expect(job.variables.GIT_DEPTH).toBe("0");
  });

  it("uses only job keywords GitLab CI knows", () => {
    const job = jobs.justshipped as Job;
    expect(Object.keys(job).sort()).toEqual(["artifacts", "image", "script", "stage", "variables"]);
    expect(Object.keys(job.image).sort()).toEqual(["entrypoint", "name"]);
    expect(Object.keys(job.artifacts).sort()).toEqual(["exclude", "paths"]);
  });

  it("leaves the team-only internal/ folder out of the artifact", () => {
    const job = jobs.justshipped as Job;
    expect(job.artifacts.exclude).toEqual(["releases/**/internal/**"]);
  });
});
