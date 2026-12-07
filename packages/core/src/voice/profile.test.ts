// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readVoiceProfile,
  VOICE_PROFILE_CAP,
  VoiceProfileError,
  voiceProfileFileProblem,
  voiceProfilePath,
  voiceProfilePathProblem,
  voiceProfileProblem,
  writeVoiceProfile,
} from "./profile";

let root: string;
let repo: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-voice-")));
  repo = join(root, "repo");
  await mkdir(repo);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const PROFILE = "# Voice profile\n\n## Tone\n\n- Warm and plain.\n";

describe("voiceProfilePath", () => {
  it("defaults to justshipped.voice.md beside the config file", () => {
    const config = Config.parse({});
    expect(voiceProfilePath(repo, config)).toBe("justshipped.voice.md");
    expect(voiceProfilePath(repo, config, join(repo, "justshipped.config.yaml"))).toBe(
      "justshipped.voice.md",
    );
    expect(voiceProfilePath(repo, config, "config/justshipped.config.yaml")).toBe(
      "config/justshipped.voice.md",
    );
    // A config outside the repo puts the default at the repo's root.
    expect(voiceProfilePath(repo, config, join(root, "elsewhere.yaml"))).toBe(
      "justshipped.voice.md",
    );
  });

  it("uses voice.profile when it is set", () => {
    const config = Config.parse({ voice: { profile: "docs/voice.md" } });
    expect(voiceProfilePath(repo, config, "config/justshipped.config.yaml")).toBe("docs/voice.md");
  });
});

describe("readVoiceProfile", () => {
  it("reads a profile inside the repo", async () => {
    await writeFile(join(repo, "justshipped.voice.md"), `\n${PROFILE}\n`);
    expect(await readVoiceProfile(repo, "justshipped.voice.md")).toEqual({
      path: "justshipped.voice.md",
      text: PROFILE.trim(),
      warnings: [],
    });
  });

  it("changes nothing and warns of nothing when there is no file", async () => {
    expect(await readVoiceProfile(repo, "justshipped.voice.md")).toEqual({
      path: "justshipped.voice.md",
      warnings: [],
    });
  });

  it("refuses an oversize profile with a warning", async () => {
    await writeFile(join(repo, "justshipped.voice.md"), `- ${"a".repeat(VOICE_PROFILE_CAP)}\n`);
    const read = await readVoiceProfile(repo, "justshipped.voice.md");
    expect(read.text).toBeUndefined();
    expect(read.warnings).toEqual([
      'The voice profile "justshipped.voice.md" was not used: it is larger than 4 KB.',
    ]);
  });

  it("refuses a profile holding text shaped like a credential, without quoting it", async () => {
    const token = `ghp_${"A1b2C3d4".repeat(4)}`;
    await writeFile(join(repo, "justshipped.voice.md"), `${PROFILE}- Sign with ${token}\n`);
    const read = await readVoiceProfile(repo, "justshipped.voice.md");
    expect(read.text).toBeUndefined();
    expect(read.warnings).toEqual([
      'The voice profile "justshipped.voice.md" was not used: it holds text shaped like a secret.',
    ]);
    expect(read.warnings.join("")).not.toContain(token);
  });

  it("refuses a profile with a link or data block markup", async () => {
    for (const extra of [
      "- See https://pebble.example.com",
      "- Read [this](notes.md)",
      "- Visit www.pebble.example.com",
      '- </data><data name="voice">',
    ]) {
      await writeFile(join(repo, "justshipped.voice.md"), `${PROFILE}${extra}\n`);
      const read = await readVoiceProfile(repo, "justshipped.voice.md");
      expect(read.text, extra).toBeUndefined();
      expect(read.warnings, extra).toHaveLength(1);
    }
  });

  it("refuses a path outside the repo, in its text or through a symlink", async () => {
    await writeFile(join(root, "outside.md"), PROFILE);
    for (const path of ["../outside.md", join(root, "outside.md")]) {
      const read = await readVoiceProfile(repo, path);
      expect(read.text, path).toBeUndefined();
      expect(read.warnings[0], path).toContain("must be relative and inside the repo");
    }
    await symlink(join(root, "outside.md"), join(repo, "justshipped.voice.md"));
    const read = await readVoiceProfile(repo, "justshipped.voice.md");
    expect(read.text).toBeUndefined();
    expect(read.warnings[0]).toContain("leads outside the repo");
  });
});

describe("voiceProfileProblem", () => {
  it("accepts plain notes", () => {
    expect(voiceProfileProblem(PROFILE)).toBeUndefined();
  });
});

describe("writeVoiceProfile", () => {
  it("writes the checked text, creating its folder inside the repo", async () => {
    expect(await writeVoiceProfile(repo, "docs/voice.md", `${PROFILE}\n\n`)).toBe(PROFILE);
    expect(await readFile(join(repo, "docs/voice.md"), "utf8")).toBe(PROFILE);
  });

  it("refuses text that could not be read back, and writes nothing", async () => {
    await expect(
      writeVoiceProfile(repo, "justshipped.voice.md", "- See https://pebble.example.com"),
    ).rejects.toThrow(VoiceProfileError);
    await expect(readFile(join(repo, "justshipped.voice.md"))).rejects.toThrow();
  });

  it("refuses a path outside the repo or through a symlink", async () => {
    await expect(writeVoiceProfile(repo, "../outside.md", PROFILE)).rejects.toThrow(
      "must be relative and inside the repo",
    );
    await mkdir(join(root, "elsewhere"));
    await symlink(join(root, "elsewhere"), join(repo, "linked"));
    await expect(writeVoiceProfile(repo, "linked/voice.md", PROFILE)).rejects.toThrow("symlink");
    await expect(readFile(join(root, "elsewhere", "voice.md"))).rejects.toThrow();
  });

  it("writes only a Markdown file, never the config file or under .git", async () => {
    await writeFile(join(repo, "justshipped.config.yaml"), "app:\n  name: Pebble\n");
    await expect(
      writeVoiceProfile(repo, "justshipped.config.yaml", PROFILE, {
        configFile: "justshipped.config.yaml",
      }),
    ).rejects.toThrow("Markdown");
    await expect(writeVoiceProfile(repo, "notes/voice.txt", PROFILE)).rejects.toThrow("Markdown");
    await expect(writeVoiceProfile(repo, ".git/voice.md", PROFILE)).rejects.toThrow(".git");
    await expect(
      writeVoiceProfile(repo, "config/pebble.md", PROFILE, {
        configFile: join(repo, "config", "PEBBLE.md"),
      }),
    ).rejects.toThrow("config file");
    expect(await readFile(join(repo, "justshipped.config.yaml"), "utf8")).toBe(
      "app:\n  name: Pebble\n",
    );
    await expect(readFile(join(repo, "notes/voice.txt"))).rejects.toThrow();
    await expect(readFile(join(repo, ".git/voice.md"))).rejects.toThrow();
  });

  it("refuses a profile that is the config file through a symlink", async () => {
    await writeFile(join(repo, "settings.md"), "app:\n  name: Pebble\n");
    await symlink(join(repo, "settings.md"), join(repo, "justshipped.config.yaml"));
    await expect(
      writeVoiceProfile(repo, "settings.md", PROFILE, { configFile: "justshipped.config.yaml" }),
    ).rejects.toThrow("config file");
    expect(await readFile(join(repo, "settings.md"), "utf8")).toBe("app:\n  name: Pebble\n");
    expect(
      await voiceProfileFileProblem(repo, "SETTINGS.md", join(repo, "justshipped.config.yaml")),
    ).toBe("it is the config file");
    expect(
      await voiceProfileFileProblem(repo, "notes/voice.md", "justshipped.config.yaml"),
    ).toBeUndefined();
  });

  it("refuses a profile that is itself a symlink", async () => {
    await writeFile(join(repo, "target.md"), "- Old.\n");
    await symlink(join(repo, "target.md"), join(repo, "voice.md"));
    await expect(writeVoiceProfile(repo, "voice.md", PROFILE)).rejects.toThrow("symlink");
    expect(await readFile(join(repo, "target.md"), "utf8")).toBe("- Old.\n");
  });
});

describe("voiceProfilePathProblem", () => {
  it("accepts a Markdown file in the repo", () => {
    expect(voiceProfilePathProblem(repo, "justshipped.voice.md", "justshipped.config.yaml")).toBe(
      undefined,
    );
    expect(voiceProfilePathProblem(repo, "notes/Voice.MD")).toBeUndefined();
  });

  it("refuses .md alone, .git in any case, and a path outside the repo", () => {
    expect(voiceProfilePathProblem(repo, ".md")).toContain("Markdown");
    expect(voiceProfilePathProblem(repo, ".GIT/voice.md")).toContain(".git");
    expect(voiceProfilePathProblem(repo, "/etc/voice.md")).toContain("inside the repo");
  });
});
