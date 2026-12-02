// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

const text = readFileSync(new URL("../templates/gitlab/justshipped.yml", import.meta.url), "utf8");
const docs = parseAllDocuments(text);

type Input = { default?: unknown; description?: unknown };
type Job = {
  stage: string;
  image: { name: string; entrypoint: string[] };
  variables: Record<string, unknown>;
  script: string[];
  artifacts: { paths: string[] };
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
    expect(Object.keys(job.artifacts)).toEqual(["paths"]);
  });
});
