// SPDX-License-Identifier: Apache-2.0
import { Config } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { resolveForge } from "./forge";
import type { GitRunner } from "./git";

const origin =
  (url: string | undefined): GitRunner =>
  async (args) => {
    if (args[0] === "remote" && url !== undefined) return `${url}\n`;
    throw new Error("no origin");
  };

const forge = (
  targets: unknown[],
  env: Record<string, string> = {},
  remote?: string,
): ReturnType<typeof resolveForge> =>
  resolveForge({
    config: Config.parse({ targets }),
    env: (name) => env[name],
    git: origin(remote),
  });

describe("resolveForge", () => {
  it("takes the forge from the config's Release target, with what it sets", async () => {
    expect(
      await forge([
        { plugin: "webhook", url: "https://hooks.pebble.example.com/x" },
        {
          plugin: "github-release",
          repo: "example/pebble",
          api_url: "https://github.pebble.example.com/api/v3/",
          token_env: "PEBBLE_TOKEN",
        },
      ]),
    ).toEqual({
      kind: "github",
      apiUrl: "https://github.pebble.example.com/api/v3",
      repo: "example/pebble",
      tokenEnv: "PEBBLE_TOKEN",
    });
    expect(
      await forge([
        { plugin: "gitlab-release", project: "group/sub/pebble", token_env: "CI_JOB_TOKEN" },
      ]),
    ).toEqual({
      kind: "gitlab",
      apiUrl: "https://gitlab.com/api/v4",
      repo: "group/sub/pebble",
      tokenEnv: "CI_JOB_TOKEN",
    });
    expect(
      await forge([
        {
          plugin: "gitea-release",
          repo: "example/pebble",
          host: "https://git.pebble.example.com/",
        },
      ]),
    ).toMatchObject({ kind: "gitea", apiUrl: "https://git.pebble.example.com/api/v1" });
  });

  it("falls back to the forge's own CI variables", async () => {
    expect(
      await forge([], { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "example/pebble" }),
    ).toEqual({
      kind: "github",
      apiUrl: "https://api.github.com",
      repo: "example/pebble",
      tokenEnv: "GITHUB_TOKEN",
    });
    expect(
      await forge([], {
        GITLAB_CI: "true",
        CI_PROJECT_PATH: "group/pebble",
        CI_SERVER_URL: "https://gitlab.pebble.example.com",
      }),
    ).toMatchObject({
      kind: "gitlab",
      apiUrl: "https://gitlab.pebble.example.com/api/v4",
      repo: "group/pebble",
    });
    // Gitea Actions sets GITHUB_REPOSITORY too, to a repository that is not on GitHub.
    expect(
      await forge([], {
        GITEA_ACTIONS: "true",
        GITHUB_REPOSITORY: "example/pebble",
        GITHUB_SERVER_URL: "https://git.pebble.example.com",
      }),
    ).toMatchObject({ kind: "gitea", apiUrl: "https://git.pebble.example.com/api/v1" });
  });

  it("falls back to an origin on a host it knows, and to nothing on one it does not", async () => {
    expect(await forge([], {}, "git@github.com:example/pebble.git")).toMatchObject({
      kind: "github",
      repo: "example/pebble",
    });
    expect(await forge([], {}, "https://gitlab.com/group/sub/pebble.git")).toMatchObject({
      kind: "gitlab",
      repo: "group/sub/pebble",
    });
    expect(await forge([], {}, "https://codeberg.org/example/pebble")).toMatchObject({
      kind: "gitea",
      apiUrl: "https://codeberg.org/api/v1",
    });
    // The token would be sent there: a host nothing vouches for is never guessed.
    expect(await forge([], {}, "https://git.pebble.example.com/example/pebble")).toBeUndefined();
    expect(await forge([], {})).toBeUndefined();
  });

  it("never names a repository from an origin on another forge", async () => {
    expect(
      await forge([{ plugin: "github-release" }], {}, "https://gitlab.com/example/pebble"),
    ).toBeUndefined();
  });

  it("refuses an address that is not plain https", async () => {
    const gitea = (host: string) =>
      forge([{ plugin: "gitea-release", repo: "example/pebble", host }]);
    expect(await gitea("http://git.pebble.example.com")).toBeUndefined();
    expect(await gitea("https://user:secret@git.pebble.example.com")).toBeUndefined();
    expect(
      await forge([
        { plugin: "github-release", repo: "example/pebble", api_url: "https://x.example.com/?a=1" },
      ]),
    ).toBeUndefined();
  });
});
