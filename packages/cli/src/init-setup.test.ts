// SPDX-License-Identifier: Apache-2.0
import { Config } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  alreadyIgnored,
  cliHints,
  forgeConflict,
  ignoreLine,
  keysSet,
  modelQuestion,
  NOTHING_FOUND,
  parseBundles,
  parseForge,
  parseModel,
  parsePlatforms,
  parseScheduler,
  parseSetupFlags,
  planSetup,
  type SetupInput,
} from "./init-setup";

const SECRET = "sentinel-value-that-must-never-be-printed";
const ORIGIN = { host: "git.pebble.example.com", path: "example/pebble", repo: "example/pebble" };

function plan(over: Partial<SetupInput> = {}, config: unknown = {}) {
  return planSetup({
    answers: { platforms: [], scheduler: "none", model: "rules", bundles: "commit" },
    config: Config.parse(config),
    hadModel: false,
    origin: undefined,
    recognised: undefined,
    found: NOTHING_FOUND,
    ...over,
  });
}

describe("set-up answers", () => {
  it("reads a platform list in any case, with commas or spaces, once each", () => {
    expect(parsePlatforms(" X, linkedin  app-store,x ", "--platforms")).toEqual({
      ok: true,
      value: ["x", "linkedin", "app-store"],
    });
    expect(parsePlatforms("none", "--platforms")).toEqual({ ok: true, value: [] });
    for (const bad of ["", " , ", "none,x", "x,tiktok"]) {
      expect(parsePlatforms(bad, "--platforms").ok).toBe(false);
    }
  });

  it("names the allowed platforms, and never repeats what was typed", () => {
    const parsed = parsePlatforms(`x,${SECRET},nope`, "--platforms");
    expect(parsed).toMatchObject({ ok: false });
    const error = parsed.ok ? "" : parsed.error;
    expect(error).toContain("2 values are not a platform");
    expect(error).toContain("json-feed, none");
    expect(error).not.toContain(SECRET);
  });

  it("takes each scheduler, model, bundle and forge answer, and the words that mean one", () => {
    expect(parseScheduler("Buffer", "--scheduler")).toEqual({ ok: true, value: "buffer" });
    expect(parseModel("claude-code", "--model")).toEqual({ ok: true, value: "claude-code" });
    expect(parseModel("none", "--model")).toEqual({ ok: true, value: "rules" });
    expect(parseBundles("yes", "Bundles")).toEqual({ ok: true, value: "commit" });
    expect(parseBundles("n", "Bundles")).toEqual({ ok: true, value: "ignore" });
    expect(parseForge("Forgejo", "--forge")).toEqual({ ok: true, value: "gitea" });
    const bad = parseScheduler(SECRET, "--scheduler");
    expect(bad).toEqual({
      ok: false,
      error: "--scheduler must be one of: buffer, mixpost, postiz, publer, typefully, none",
    });
    // A name every object has is not an alias.
    for (const word of ["constructor", "toString", "__proto__"]) {
      expect(parseScheduler(word, "--scheduler").ok).toBe(false);
      expect(parseForge(word, "--forge").ok).toBe(false);
    }
  });

  it("stops at the first flag it cannot use", () => {
    expect(parseSetupFlags({})).toEqual({ ok: true, value: {} });
    expect(
      parseSetupFlags({ platforms: "x", scheduler: "none", model: "codex", bundles: "ignore" }),
    ).toEqual({
      ok: true,
      value: { platforms: ["x"], scheduler: "none", model: "codex", bundles: "ignore" },
    });
    expect(parseSetupFlags({ platforms: "x", model: "gpt", forge: "svn" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("--model"),
    });
  });

  it("finds provider keys by name, and an empty one is not set", () => {
    const env = (name: string) =>
      ({ OPENAI_API_KEY: SECRET, ANTHROPIC_API_KEY: "" })[name] as string | undefined;
    expect(keysSet(env)).toEqual(["openai"]);
    expect(modelQuestion({ ...NOTHING_FOUND, keys: ["openai"] })).not.toContain(SECRET);
  });
});

describe("the .gitignore line", () => {
  it("is the folder from the repository root, for a plain path inside it", () => {
    expect(ignoreLine("releases")).toBe("/releases/");
    expect(ignoreLine("./docs/launch/")).toBe("/docs/launch/");
    for (const dir of ["", ".", "..", "../out", "/tmp/out", "a/../b", "a b", "a/*", "!x", "#x"]) {
      expect(ignoreLine(dir)).toBeUndefined();
    }
  });

  it("is not added twice, however the folder was spelled", () => {
    for (const entry of ["releases", "releases/", "/releases", "/releases/", "/releases/  \r"]) {
      expect(alreadyIgnored(`dist\n${entry}\n`, "/releases/")).toBe(true);
    }
    // Git reads a space at the start of a line as part of the name.
    for (const entry of ["", "releases-old/", "docs/releases/", "# /releases/", " /releases/"]) {
      expect(alreadyIgnored(`${entry}\n`, "/releases/")).toBe(false);
    }
    // The last line that names the folder wins.
    expect(alreadyIgnored("!/releases/\n", "/releases/")).toBe(false);
    expect(alreadyIgnored("/releases/\n!/releases/\n", "/releases/")).toBe(false);
    expect(alreadyIgnored("!releases\n/releases/\n", "/releases/")).toBe(true);
  });
});

describe("the set-up plan", () => {
  it("changes nothing for the defaults but what it says", () => {
    const made = plan();
    expect(made).toMatchObject({ sources: [{ plugin: "git" }], channels: [] });
    for (const key of ["store", "feed", "email", "target", "model", "ignore", "forgeComment"]) {
      expect(made).not.toHaveProperty(key);
    }
    expect(made.modelComment.join("\n")).toContain("provider: anthropic");
  });

  it("writes an address only for a host that was not recognised", () => {
    const known = plan({ origin: { ...ORIGIN, host: "github.com" }, recognised: "github" });
    expect(known.sources).toEqual([{ plugin: "git" }, { plugin: "github" }]);

    const asked = (forge: "github" | "gitlab" | "gitea") =>
      plan({
        origin: { ...ORIGIN, port: "8443" },
        answers: { platforms: [], scheduler: "none", model: "rules", bundles: "commit", forge },
      }).sources[1];
    expect(asked("gitlab")).toEqual({
      plugin: "gitlab",
      host: "https://git.pebble.example.com:8443",
    });
    expect(asked("gitea")).toEqual({
      plugin: "gitea",
      host: "https://git.pebble.example.com:8443",
    });
    expect(asked("github")).toEqual({
      plugin: "github",
      api_url: "https://git.pebble.example.com:8443/api/v3",
    });

    const unknown = plan({ origin: ORIGIN });
    expect(unknown.sources).toEqual([{ plugin: "git" }]);
    expect(unknown.notes.join("\n")).toContain("a host is never guessed from its name");
  });

  it("refuses a forge answer that contradicts a recognised host", () => {
    const origin = { ...ORIGIN, host: "gitlab.com" };
    expect(forgeConflict("github", "gitlab", origin)).toContain("gitlab.com");
    expect(forgeConflict("gitlab", "gitlab", origin)).toBeUndefined();
    expect(forgeConflict("none", "gitlab", origin)).toBeUndefined();
    expect(forgeConflict("gitea", undefined, ORIGIN)).toBeUndefined();
  });

  it("names the key variable of a key provider and nothing for the others", () => {
    const model = (name: SetupInput["answers"]["model"]) =>
      plan({ answers: { platforms: [], scheduler: "none", model: name, bundles: "commit" } });
    expect(model("google").model).toEqual({
      provider: "google",
      api_key_env: "GOOGLE_GENERATIVE_AI_API_KEY",
    });
    expect(model("ollama").model).toEqual({ provider: "ollama" });
    // The workflow examples pass one provider's key: any other is named as a line to add.
    expect(model("google").notes.join("\n")).toContain(
      "do not pass GOOGLE_GENERATIVE_AI_API_KEY to the Just Shipped step",
    );
    expect(model("anthropic").notes.join("\n")).not.toContain("that step's `env`");
    expect(model("codex").model).toEqual({ provider: "codex" });
    expect(model("codex").modelComment).toEqual([]);
  });

  it("leaves the commented block out when a model block is already there", () => {
    expect(plan({ hadModel: true }).modelComment).toEqual([]);
    // Rules never takes the block away, so the note says it stays.
    expect(plan({ hadModel: true }).model).toBeUndefined();
    expect(plan({ hadModel: true }).notes.join("\n")).toContain(
      "The model block of the config that was here is kept as it was",
    );
    expect(plan().notes.join("\n")).not.toContain("kept as it was, so it still says");
    const found = { ...NOTHING_FOUND, codex: "ready" as const };
    expect(plan({ found }).modelComment.join("\n")).toContain("provider: codex");
    expect(cliHints(found)).toHaveLength(1);
    expect(cliHints(NOTHING_FOUND)).toEqual([]);
  });

  it("says what a self-hosted scheduler still needs", () => {
    const notes = (scheduler: SetupInput["answers"]["scheduler"]) =>
      plan({
        answers: { platforms: [], scheduler, model: "rules", bundles: "commit" },
      }).notes.join("\n");
    expect(notes("mixpost")).toContain("`host`");
    expect(notes("mixpost")).toContain("`workspace`");
    expect(notes("postiz")).toContain("self-hosted Postiz");
    expect(notes("buffer")).not.toContain("`host`");
  });
});
