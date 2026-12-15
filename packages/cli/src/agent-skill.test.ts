// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "@justshipped/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { envOf } from "./health-fixtures";
import { initCommand, SKILL_FILES } from "./init";
import { agentSkillSource } from "./init-assets.generated";
import { createMcpServer } from "./mcp";
import { run } from "./run";

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-skill-"));
  dirs.push(dir);
  return dir;
}
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const never = (): Promise<boolean> => {
  throw new Error("init asked a question");
};
const read = (dir: string, file: string) => readFile(join(dir, file), "utf8");

/** The MCP tools the skill tells an agent to use, with the arguments it names. */
const SKILL_TOOLS: Record<string, string[]> = {
  status: [],
  generate: ["dry_run", "no_ai"],
  read_bundle: [],
  read_file: [],
  write_file: [],
  render: [],
  studio: [],
  publish_plan: [],
};

describe("the agent skill", () => {
  it("has front matter with a name and a description", () => {
    const match = /^---\n([\s\S]*?)\n---\n/.exec(agentSkillSource);
    expect(match).not.toBeNull();
    const front = parse(match?.[1] ?? "") as Record<string, unknown>;
    expect(front.name).toBe("justshipped");
    expect(typeof front.description).toBe("string");
    const description = front.description as string;
    expect(description.length).toBeGreaterThan(0);
    // The shortest limit among the agents that read it (the Agent Skills format's 1024).
    expect(description.length).toBeLessThanOrEqual(1024);
  });

  it("names only CLI commands and options that exist", async () => {
    const dir = await tempDir();
    const named = [...agentSkillSource.matchAll(/`(?:npx )?justshipped ([a-z]+)([^`]*)`/g)];
    expect(named.length).toBeGreaterThan(0);
    const commands = new Set(named.map((match) => match[1] as string));
    for (const command of ["doctor", "generate", "studio", "render", "publish"]) {
      expect(commands).toContain(command);
    }
    for (const [, command, rest] of named) {
      const help = await run([command as string, "--help"], envOf(dir));
      expect(help.code, `justshipped ${command}`).toBe(ExitCode.Ok);
      for (const flag of (rest ?? "").match(/--[a-z-]+/g) ?? []) {
        expect(help.stdout, `justshipped ${command} ${flag}`).toContain(flag);
      }
    }
    // A flag named on its own, such as `--no-ai`, belongs to one of those commands.
    const helps = await Promise.all(
      [...commands].map(async (command) => (await run([command, "--help"], envOf(dir))).stdout),
    );
    for (const [, flag] of agentSkillSource.matchAll(/`(--[a-z-]+)[^`]*`/g)) {
      expect(
        helps.some((text) => text.includes(flag as string)),
        flag,
      ).toBe(true);
    }
  });

  it("names only MCP tools and arguments the server has, and no tool that publishes", async () => {
    const dir = await tempDir();
    const mcp = createMcpServer({}, envOf(dir));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await mcp.server.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    try {
      const { tools } = await client.listTools();
      for (const [name, args] of Object.entries(SKILL_TOOLS)) {
        expect(agentSkillSource).toContain(`\`${name}\``);
        const tool = tools.find((candidate) => candidate.name === name);
        expect(tool, name).toBeDefined();
        for (const arg of args) {
          expect(agentSkillSource).toContain(`\`${arg}`);
          expect(Object.keys(tool?.inputSchema.properties ?? {}), `${name} ${arg}`).toContain(arg);
        }
      }
    } finally {
      await client.close();
      await mcp.close();
    }
  });
});

describe("init --agent-skill", () => {
  it("writes the skill for Claude Code and Codex, and nothing else", async () => {
    const dir = await tempDir();
    // With nobody to ask, nothing is written until --yes says to.
    const stopped = await initCommand(["--agent-skill"], {
      ...envOf(dir),
      interactive: false,
      confirm: never,
    });
    expect(stopped.code).toBe(ExitCode.Unexpected);
    expect(stopped.stderr).toContain("--yes");
    expect(await readdir(dir)).toEqual([]);

    const result = await initCommand(["--agent-skill", "--yes"], {
      ...envOf(dir),
      interactive: false,
      confirm: never,
    });
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    for (const file of SKILL_FILES) {
      expect(result.stdout).toContain(`✓ ${file}`);
      expect(await read(dir, file)).toBe(agentSkillSource);
    }
    expect((await readdir(dir)).sort()).toEqual([".agents", ".claude"]);
  });

  it("asks first at a terminal, and writes nothing on no", async () => {
    const dir = await tempDir();
    const questions: string[] = [];
    const result = await initCommand(["--agent-skill"], {
      ...envOf(dir),
      interactive: true,
      confirm: (question) => {
        questions.push(question);
        return Promise.resolve(false);
      },
    });
    expect(result).toMatchObject({ code: ExitCode.Ok, stdout: "Nothing written.\n" });
    expect(questions).toHaveLength(1);
    for (const file of SKILL_FILES) expect(questions[0]).toContain(file);
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses to replace a skill without --force, and replaces it with --force", async () => {
    const dir = await tempDir();
    const [claude, codex] = SKILL_FILES;
    await mkdir(join(dir, ".claude", "skills", "justshipped"), { recursive: true });
    await writeFile(join(dir, claude), "edited by a person\n");

    const again = await initCommand(["--agent-skill", "--yes"], envOf(dir));
    expect(again.code).toBe(ExitCode.Unexpected);
    expect(again.stdout).toBe("");
    expect(again.stderr).toContain(claude);
    expect(again.stderr).toContain("--force");
    expect(await read(dir, claude)).toBe("edited by a person\n");
    expect(existsSync(join(dir, codex))).toBe(false);

    const forced = await initCommand(["--agent-skill", "--yes", "--force"], envOf(dir));
    expect(forced.code).toBe(ExitCode.Ok);
    for (const file of SKILL_FILES) expect(await read(dir, file)).toBe(agentSkillSource);
  });

  it("never writes through a symbolic link, even with --force", async () => {
    const dir = await tempDir();
    const outside = await tempDir();
    await symlink(outside, join(dir, ".claude"));
    for (const args of [
      ["--agent-skill", "--yes"],
      ["--agent-skill", "--yes", "--force"],
    ]) {
      const result = await initCommand(args, envOf(dir));
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("symbolic link");
      expect(result.stderr).toContain(".claude");
      expect(await readdir(outside)).toEqual([]);
      expect(existsSync(join(dir, ".agents"))).toBe(false);
    }
  });

  it("never replaces a skill file that is itself a link", async () => {
    const dir = await tempDir();
    const outside = await tempDir();
    const target = join(outside, "kept.md");
    await writeFile(target, "kept\n");
    await mkdir(join(dir, ".agents", "skills", "justshipped"), { recursive: true });
    await symlink(target, join(dir, SKILL_FILES[1]));
    const result = await initCommand(["--agent-skill", "--yes", "--force"], envOf(dir));
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain(SKILL_FILES[1]);
    expect(await readFile(target, "utf8")).toBe("kept\n");
    expect(existsSync(join(dir, SKILL_FILES[0]))).toBe(false);
  });

  it("is in the help", async () => {
    const help = await initCommand(["--help"], envOf(await tempDir()));
    expect(help.stdout).toContain("--agent-skill");
    for (const file of SKILL_FILES) expect(help.stdout).toContain(file);
  });
});
