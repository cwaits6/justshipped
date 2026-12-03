// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { GitRunner } from "../flow";
import { originRemote, originRepo, repoFromEnv } from "./origin";

const remote =
  (url: string): GitRunner =>
  async () =>
    `${url}\n`;

describe("originRepo", () => {
  it.each([
    ["https://github.com/example/pebble.git", "github.com"],
    ["https://github.com/example/pebble", "github.com"],
    ["git@github.com:example/pebble.git", "github.com"],
    ["ssh://git@git.pebble.example.com:2222/example/pebble.git", "git.pebble.example.com"],
  ])("reads %s", async (url, host) => {
    expect(await originRepo(remote(url))).toEqual({ host, repo: "example/pebble" });
  });

  it.each(["/srv/git/pebble.git", "https://github.com/example", "git@github.com:a/b/c.git", ""])(
    "has no answer for %j",
    async (url) => {
      expect(await originRepo(remote(url))).toBeUndefined();
    },
  );

  it("has no answer when there is no origin remote", async () => {
    expect(await originRepo(() => Promise.reject(new Error("No such remote")))).toBeUndefined();
  });
});

describe("originRemote", () => {
  it("keeps a path with subgroups, which is not an owner/name", async () => {
    expect(await originRemote(remote("git@gitlab.com:example/apps/pebble.git"))).toEqual({
      host: "gitlab.com",
      path: "example/apps/pebble",
    });
    expect(await originRemote(remote("https://codeberg.org/example/pebble.git"))).toEqual({
      host: "codeberg.org",
      path: "example/pebble",
      repo: "example/pebble",
    });
    expect(await originRemote(remote("https://gitlab.com/example/../pebble"))).toBeUndefined();
  });
});

describe("repoFromEnv", () => {
  it("takes owner/name and refuses anything else", () => {
    expect(repoFromEnv(() => "example/pebble")).toBe("example/pebble");
    expect(repoFromEnv(() => "example/../pebble")).toBeUndefined();
    expect(repoFromEnv(() => "../..")).toBeUndefined();
    expect(repoFromEnv(() => undefined)).toBeUndefined();
  });
});
