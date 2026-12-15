// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkCodexCli } from "./codex";
import { checkClaudeCli } from "./index";

const ACCOUNT = "casey@pebble.example.com";
const TOKEN = "pebble-placeholder-token-000";

const scratch: string[] = [];
afterAll(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

/**
 * A folder holding a fake CLI, used as the whole `PATH` but for the system folders the script's
 * own `sleep` needs. With no CLI the folder is the whole `PATH`, so one installed here is not found. The script appends each argv it is run with to `calls`, and the names of the
 * credential variables it was given to `env`.
 */
async function fakeCli(name: "claude" | "codex" | undefined, body = "") {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-cli-"));
  scratch.push(dir);
  if (name !== undefined) {
    const script = `#!/bin/sh
echo "$*" >> "${dir}/calls"
env | grep -E '^(ANTHROPIC|OPENAI|CODEX)_' | cut -d= -f1 >> "${dir}/env"
${body}
`;
    await writeFile(join(dir, name), script);
    await chmod(join(dir, name), 0o755);
  }
  const calls = async () =>
    existsSync(join(dir, "calls"))
      ? (await readFile(join(dir, "calls"), "utf8")).trim().split("\n")
      : [];
  const given = async () =>
    existsSync(join(dir, "env")) ? (await readFile(join(dir, "env"), "utf8")).trim() : "";
  return {
    env: {
      PATH: (name === undefined ? [dir] : [dir, "/usr/bin", "/bin"]).join(delimiter),
    } as NodeJS.ProcessEnv,
    calls,
    given,
  };
}

/** A Claude Code that answers its version, lists `auth status`, and prints `status`. */
const claude = (
  status: string,
  help = "Commands:\n  login    Sign in\n  status [options]  Show authentication status",
) => `
case "$*" in
  "--version") echo "2.1.0 (Claude Code)" ;;
  "auth --help") cat <<'HELP'
Usage: claude auth [options] [command]

${help}
HELP
    ;;
  "auth status --json") ${status}
    ;;
  *) echo "a prompt was run" >> "$(dirname "$0")/prompted"; exit 2 ;;
esac`;

const json = (value: unknown) => `cat <<'JSON'\n${JSON.stringify(value, null, 2)}\nJSON`;

describe("checkClaudeCli", () => {
  it("is missing when no claude is on PATH", async () => {
    const { env } = await fakeCli(undefined);
    expect(await checkClaudeCli({ env })).toBe("missing");
  });

  it("is ready when the status says it is signed in, and returns nothing the CLI printed", async () => {
    const status = { loggedIn: true, email: ACCOUNT, orgName: "Pebble", token: TOKEN };
    const { env, calls } = await fakeCli("claude", claude(json(status)));
    const state = await checkClaudeCli({ env });
    expect(state).toBe("ready");
    expect(JSON.stringify(state)).not.toContain(ACCOUNT);
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    expect(await calls()).toEqual(["--version", "auth --help", "auth status --json"]);
  });

  it("is signed out when the status says so, whatever the exit code", async () => {
    for (const exit of [0, 1]) {
      const { env } = await fakeCli(
        "claude",
        claude(`${json({ loggedIn: false, authMethod: "none" })}\n    exit ${exit}`),
      );
      expect(await checkClaudeCli({ env })).toBe("signed-out");
    }
  });

  it("reads the status from stdout, whatever the CLI warns about on stderr", async () => {
    const { env } = await fakeCli(
      "claude",
      claude(`echo "warning: an update is available" >&2\n    ${json({ loggedIn: true })}`),
    );
    expect(await checkClaudeCli({ env })).toBe("ready");
  });

  it("never runs the status command on a CLI whose help does not list it", async () => {
    const { env, calls } = await fakeCli(
      "claude",
      claude(json({ loggedIn: true }), "Commands:\n  login    Sign in\n  logout   Sign out"),
    );
    expect(await checkClaudeCli({ env })).toBe("unknown");
    expect(await calls()).toEqual(["--version", "auth --help"]);
  });

  it.each([
    ["is not JSON", `echo "Signed in as ${ACCOUNT}"`],
    ["has no loggedIn field", json({ email: ACCOUNT })],
    ["has a loggedIn that is not a boolean", json({ loggedIn: "yes" })],
    ["is empty", "exit 1"],
  ])("could not tell when the status %s", async (_case, status) => {
    const { env } = await fakeCli("claude", claude(status));
    expect(await checkClaudeCli({ env })).toBe("unknown");
  });

  it("could not tell when the version command fails or the help fails", async () => {
    const broken = await fakeCli("claude", "exit 3");
    expect(await checkClaudeCli({ env: broken.env })).toBe("unknown");
    const noHelp = await fakeCli(
      "claude",
      'case "$*" in "--version") echo 1.0.0 ;; *) exit 1 ;; esac',
    );
    expect(await checkClaudeCli({ env: noHelp.env })).toBe("unknown");
    expect(await noHelp.calls()).toEqual(["--version", "auth --help"]);
  });

  it("gives up on a call that hangs past the time-box", async () => {
    const { env } = await fakeCli("claude", claude("sleep 30"));
    const started = Date.now();
    expect(await checkClaudeCli({ env, timeoutMs: 300 })).toBe("unknown");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("checks the login a run would use: the API credential variables are dropped", async () => {
    const { env, given } = await fakeCli("claude", claude(json({ loggedIn: true })));
    const state = await checkClaudeCli({
      env: {
        ...env,
        ANTHROPIC_API_KEY: TOKEN,
        ANTHROPIC_AUTH_TOKEN: TOKEN,
        ANTHROPIC_MODEL: "pebble-model",
      },
    });
    expect(state).toBe("ready");
    // Every other variable is passed on, on each of the three calls.
    expect((await given()).split("\n")).toEqual(Array(3).fill("ANTHROPIC_MODEL"));
  });

  it("never sends a prompt", async () => {
    const { env } = await fakeCli("claude", claude(json({ loggedIn: true })));
    await checkClaudeCli({ env });
    const dir = (env.PATH as string).split(delimiter)[0] as string;
    expect(existsSync(join(dir, "prompted"))).toBe(false);
  });
});

describe("checkCodexCli", () => {
  it("is missing when no codex is on PATH", async () => {
    const { env } = await fakeCli(undefined);
    expect(await checkCodexCli({ env })).toBe("missing");
  });

  it("is ready when signed in with ChatGPT", async () => {
    const { env, calls } = await fakeCli("codex", `echo "Logged in using ChatGPT (${ACCOUNT})"`);
    expect(await checkCodexCli({ env })).toBe("ready");
    expect(await calls()).toEqual(["login status"]);
  });

  it.each([
    ["is not signed in", 'echo "Not logged in" >&2; exit 1'],
    ["is signed in with an API key", 'echo "Logged in using an API key"'],
    ["names ChatGPT but is not signed in", 'echo "Not logged in. Use ChatGPT" >&2; exit 1'],
  ])("is signed out when it %s", async (_case, body) => {
    const { env } = await fakeCli("codex", body);
    expect(await checkCodexCli({ env })).toBe("signed-out");
  });

  it("could not tell when the status fails without saying it is signed out", async () => {
    const { env } = await fakeCli("codex", 'echo "Error loading configuration" >&2; exit 1');
    expect(await checkCodexCli({ env })).toBe("unknown");
  });

  it("could not tell when the status hangs past the time-box", async () => {
    const { env } = await fakeCli("codex", "sleep 30");
    expect(await checkCodexCli({ env, timeoutMs: 300 })).toBe("unknown");
  });

  it("drops the API credential variables a run drops", async () => {
    const { env, given } = await fakeCli("codex", 'echo "Logged in using ChatGPT"');
    await checkCodexCli({
      env: { ...env, OPENAI_API_KEY: TOKEN, CODEX_API_KEY: TOKEN, OPENAI_ORG_ID: "pebble" },
    });
    expect(await given()).toBe("OPENAI_ORG_ID");
  });
});
