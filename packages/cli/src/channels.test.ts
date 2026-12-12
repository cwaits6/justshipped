// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { run } from "./run";

const KEY = "pebble-test-key-value";
const MIXPOST = "https://mixpost.pebble.example.com/mixpost";
/** Text a service could answer with: escapes, a direction override, a command, YAML. */
const HOSTILE = '\u001b[31mPebble\u202e\n"; rm -rf /\ntargets: []\n  - plugin: exec';

/** A payload recorded in the plugin's own fixtures. */
const recorded = (plugin: string, name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../../plugins/target-${plugin}/src/__fixtures__/${name}.json`, import.meta.url),
      "utf8",
    ),
  );

type Answer = (url: URL, body: unknown) => unknown;

/** What each service answers its listing requests, from the recorded payloads. */
const SERVICES: Record<string, Answer> = {
  buffer: (_url, body) =>
    recorded(
      "buffer",
      String((body as { query?: string })?.query).includes("organizations")
        ? "organizations"
        : "channels",
    ),
  postiz: () => recorded("postiz", "integrations"),
  publer: (url) =>
    recorded("publer", url.pathname.endsWith("/workspaces") ? "workspaces" : "accounts"),
  mixpost: (url) =>
    recorded("mixpost", url.pathname.endsWith("/workspaces") ? "workspaces" : "accounts"),
  typefully: (url) =>
    recorded("typefully", url.pathname === "/v2/social-sets" ? "social-sets" : "social-set"),
};

function service(answer: Answer) {
  const sent: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    sent.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const answered = answer(url, body);
    if (typeof answered === "number") {
      return new Response(JSON.stringify({ error: `bad key ${KEY}` }), { status: answered });
    }
    return Response.json(answered);
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "justshipped-channels-"));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

const CONFIG = "justshipped.config.yaml";
const config = (targets: string) =>
  writeFile(join(cwd, CONFIG), `app:\n  name: Pebble\ntargets:\n${targets}`);
const configText = () => readFile(join(cwd, CONFIG), "utf8");

function channels(args: string[], fetch: typeof globalThis.fetch, env: boolean | string = true) {
  const key = typeof env === "string" ? env : KEY;
  return run(["channels", ...args], {
    cwd,
    fetch,
    getEnv: (name) => (env !== false && name.endsWith("_API_KEY") ? key : undefined),
  });
}

/** The YAML the command printed to paste: the lines from `targets:` to the next blank one. */
function printedYaml(stdout: string): unknown[] {
  const blocks: unknown[] = [];
  const lines = stdout.split("\n");
  for (let at = 0; at < lines.length; at++) {
    if (lines[at] !== "targets:") continue;
    let end = at;
    while (end < lines.length && lines[end] !== "") end++;
    blocks.push(parse(lines.slice(at, end).join("\n")));
  }
  return blocks;
}

const CASES = [
  {
    id: "buffer",
    entry: "  - plugin: buffer\n",
    expected: {
      plugin: "buffer",
      channels: { x: "6650f1a2pebblex", linkedin: "6650f1a2pebbleli" },
    },
    row: /Pebble\s+twitter\s+6650f1a2pebblex\s+x/,
  },
  {
    id: "postiz",
    entry: "  - plugin: postiz\n",
    // The LinkedIn integration is disabled, so it is listed and not mapped.
    expected: { plugin: "postiz", channels: { x: "cm4pebblex0001", bluesky: "cm4pebblebs0002" } },
    row: /Pebble\s+linkedin\s+cm4pebbleli0003\s+linkedin\s+disabled in Postiz/,
  },
  {
    id: "publer",
    entry: "  - plugin: publer\n",
    expected: {
      plugin: "publer",
      workspace_id: "66f0pebblews",
      channels: { x: "66f0pebblex", linkedin: "66f0pebbleli" },
    },
    row: /Pebble boards\s+pinterest\s+66f0pebblepin\s+-/,
  },
  {
    id: "mixpost",
    entry: `  - plugin: mixpost\n    host: ${MIXPOST}\n`,
    expected: {
      plugin: "mixpost",
      workspace: "0d9c8f4e-pebble",
      channels: { x: "1", mastodon: "4" },
    },
    row: /Pebble page\s+facebook_page\s+7\s+facebook\s+needs reconnecting in Mixpost/,
  },
  {
    id: "typefully",
    entry: "  - plugin: typefully\n",
    expected: {
      plugin: "typefully",
      social_set_id: "12345",
      channels: { x: "x", bluesky: "bluesky" },
    },
    row: /pebbleapp\s+x\s+x\s+x/,
  },
] as const;

describe("justshipped channels", () => {
  it("is listed in the help", async () => {
    expect((await run([])).stdout).toContain("channels <target>");
    const help = await run(["channels", "--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Usage: justshipped channels <target>");
  });

  describe.each(CASES.map((entry) => [entry.id, entry] as const))(
    "%s",
    (id, { entry, expected, row }) => {
      it("prints the table and the YAML to paste, and leaves the config alone", async () => {
        await config(entry);
        const before = await configText();
        const { fetch } = service(SERVICES[id] as Answer);
        const result = await channels([id], fetch);
        expect(result.stderr).toBe("");
        expect(result.code).toBe(0);
        expect(result.stdout).toMatch(/NAME\s+NETWORK\s+ID\s+CHANNEL/);
        expect(result.stdout).toMatch(row);
        expect(printedYaml(result.stdout)).toEqual([{ targets: [expected] }]);
        expect(result.stdout).toContain(`Set these on the ${id} entry in ${CONFIG}`);
        expect(await configText()).toBe(before);
      });

      it("--write makes the entry one the plugin takes", async () => {
        await config(entry);
        const { fetch } = service(SERVICES[id] as Answer);
        const result = await channels([id, "--write"], fetch);
        expect(result.stderr).toBe("");
        expect(result.code).toBe(0);
        expect(parse(await configText()).targets[0]).toMatchObject(expected);
        const plugins = await run(["plugins", "--json"], { cwd, getEnv: () => KEY });
        const rows: { where?: string; settings?: { valid: boolean } }[] = JSON.parse(
          plugins.stdout,
        ).plugins;
        expect(rows.find((found) => found.where === "targets[0]")?.settings?.valid).toBe(true);
      });

      it("--json carries the same listing", async () => {
        await config(entry);
        const { fetch } = service(SERVICES[id] as Answer);
        const result = await channels([id, "--json"], fetch);
        expect(result.code).toBe(0);
        const json = JSON.parse(result.stdout);
        expect(json.target).toBe(id);
        expect(json.groups).toHaveLength(1);
        expect(json.groups[0].mapping).toEqual(expected.channels);
      });

      it("never prints the key: listed, refused, or failed", async () => {
        await config(entry);
        const outcomes = [
          await channels([id], service(SERVICES[id] as Answer).fetch),
          await channels([id, "--json"], service(SERVICES[id] as Answer).fetch),
          await channels([id], service(() => 401).fetch),
          await channels([id], service(() => 500).fetch),
          await channels([id], (async () => {
            throw new Error(`connect failed (authorization: Bearer ${KEY})`);
          }) as unknown as typeof globalThis.fetch),
        ];
        expect(outcomes.map((outcome) => outcome.code)).toEqual([0, 0, 6, 6, 6]);
        for (const outcome of outcomes) {
          expect(outcome.stdout).not.toContain(KEY);
          expect(outcome.stderr).not.toContain(KEY);
          expect(outcome.stderr).not.toContain("bad key");
        }
        expect(outcomes[2]?.stderr).toMatch(/rejected the .* in [A-Z]+_API_KEY\n$/);
      });

      it("says which variable to set when there is no key, and sends nothing", async () => {
        await config(entry);
        const { fetch, sent } = service(SERVICES[id] as Answer);
        const result = await channels([id], fetch, false);
        expect(result.code).toBe(6);
        expect(result.stderr).toMatch(/^justshipped channels: Set [A-Z]+_API_KEY to a /);
        expect(sent).toEqual([]);
      });
    },
  );

  it("prints a hostile name as inert text, and keeps it out of the YAML", async () => {
    await config("  - plugin: publer\n");
    const { fetch } = service((url) =>
      url.pathname.endsWith("/workspaces")
        ? [{ id: "66f0pebblews", name: HOSTILE }]
        : [
            { id: "66f0pebblex", name: HOSTILE, provider: "twitter" },
            { id: "66f0pebbleli", name: "Pebble", provider: HOSTILE },
          ],
    );
    const result = await channels(["publer"], fetch);
    expect(result.code).toBe(0);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the test is that there are none
    const unsafe = /[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
    expect(result.stdout).not.toMatch(unsafe);
    // The name's own line breaks did not make lines: its YAML and its command stay in one row.
    const rows = result.stdout.split("\n").filter((line) => line.includes("rm -rf"));
    expect(rows).toHaveLength(3);
    for (const line of rows) expect(line).toMatch(/^\S|^ {2}\S/);
    expect(result.stdout.split("\n").filter((line) => line.startsWith("targets:"))).toHaveLength(1);
    expect(printedYaml(result.stdout)).toEqual([
      {
        targets: [
          { plugin: "publer", workspace_id: "66f0pebblews", channels: { x: "66f0pebblex" } },
        ],
      },
    ]);
    const json = await channels(["publer", "--json"], fetch);
    expect(json.stdout).not.toMatch(/[\u202a-\u202e]/);
    expect(json.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(json.stdout).groups[0].label).toBe(HOSTILE);
  });

  it.each([
    ["a quote and a backslash", 'pebble"key\\value'],
    ["a character --json escapes", "pebble\u202ekey-value"],
    ["a control character and spaces", "pebble\u0007key  value"],
    ["fewer than eight characters", "pbl-k1"],
    ["more characters than a name is shown with", `pebble-${"k".repeat(80)}`],
  ])("never prints a key with %s, even when the service answers with it", async (_, key) => {
    await config("  - plugin: publer\n");
    const answer: Answer = (url) =>
      url.pathname.endsWith("/workspaces")
        ? [{ id: "66f0pebblews", name: `Pebble ${key}` }]
        : [{ id: "66f0pebblex", name: `Pebble ${key} app`, provider: key, type: "page" }];
    const outcomes = [
      await channels(["publer"], service(answer).fetch, key),
      await channels(["publer", "--json"], service(answer).fetch, key),
      await channels(
        ["publer"],
        (async () => {
          throw new Error(`connect failed (authorization: Bearer ${key})`);
        }) as unknown as typeof globalThis.fetch,
        key,
      ),
    ];
    expect(outcomes.map((outcome) => outcome.code)).toEqual([0, 0, 6]);
    // As read, as JSON writes it, and as the table would have cut it short.
    const forms = [key, JSON.stringify(key).slice(1, -1), key.slice(0, 40)];
    for (const outcome of outcomes) {
      for (const form of forms) {
        expect(outcome.stdout).not.toContain(form);
        expect(outcome.stderr).not.toContain(form);
      }
    }
    expect(outcomes[0]?.stdout).toContain("[hidden]");
    expect(JSON.stringify(JSON.parse(outcomes[1]?.stdout ?? ""))).not.toContain(
      JSON.stringify(key).slice(1, -1),
    );
    expect(JSON.parse(outcomes[1]?.stdout ?? "").groups[0].channels[0].name).toBe(
      "Pebble [hidden] app",
    );
  });

  it("does not map or write an id that is not a plain value", async () => {
    await config("  - plugin: buffer\n");
    const before = await configText();
    const { fetch } = service((_url, body) =>
      String((body as { query: string }).query).includes("organizations")
        ? { data: { account: { organizations: [{ id: "org1", name: "Pebble" }] } } }
        : {
            data: {
              channels: [
                { id: "1\ntargets: []", name: "Pebble", service: "twitter" },
                { id: "6650f1a2pebbleli", name: "Pebble", service: "linkedin" },
              ],
            },
          },
    );
    const result = await channels(["buffer", "--write"], fetch);
    expect(result.code).toBe(0);
    expect(parse(await configText()).targets).toEqual([
      { plugin: "buffer", channels: { linkedin: "6650f1a2pebbleli" } },
    ]);
    expect(await configText()).toContain(before.trimEnd());
  });

  it("lists a channel with two accounts and leaves the choice to a person", async () => {
    await config("  - plugin: postiz\n");
    const { fetch } = service(() => [
      { id: "cm4pebblex0001", name: "Pebble", identifier: "x" },
      { id: "cm4pebblex0009", name: "Pebble Labs", identifier: "x" },
      { id: "cm4pebblebs0002", name: "Pebble", identifier: "bluesky" },
    ]);
    const result = await channels(["postiz"], fetch);
    expect(result.stdout).toContain("x: more than one account. Pick one and map it by hand.");
    expect(printedYaml(result.stdout)).toEqual([
      { targets: [{ plugin: "postiz", channels: { bluesky: "cm4pebblebs0002" } }] },
    ]);
  });

  describe("--write", () => {
    const COMMENTED = `# Pebble's release notes
app:
  name: Pebble   # the app

targets:
  # Drafts for review, never posts.
  - plugin: folder
    dir: out

  - plugin: publer   # the scheduler
    id: social
    # the one we keep by hand
    channels: { linkedin: custom-li }
    api_key_env: "PUBLER_API_KEY"

outputs:
  bundle_dir:   releases   # where bundles go
`;

    it("keeps comments, order and formatting, and an existing mapping", async () => {
      await writeFile(join(cwd, CONFIG), COMMENTED);
      const { fetch } = service(SERVICES.publer as Answer);
      const result = await channels(["social", "--write"], fetch);
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`${CONFIG}: set workspace_id, channels.x`);
      expect(result.stdout).toContain("Kept as they were: channels.linkedin");
      expect(await configText()).toBe(
        // Only the entry changes; the spacing and comments around it are byte for byte the same.
        COMMENTED.replace(
          `  - plugin: publer   # the scheduler
    id: social
    # the one we keep by hand
    channels: { linkedin: custom-li }
    api_key_env: "PUBLER_API_KEY"
`,
          `  - plugin: publer # the scheduler
    id: social
    # the one we keep by hand
    channels: { linkedin: custom-li, x: 66f0pebblex }
    api_key_env: "PUBLER_API_KEY"
    workspace_id: 66f0pebblews
`,
        ),
      );

      const written = await configText();
      const again = await channels(["social", "--write"], fetch);
      expect(again.code).toBe(0);
      expect(again.stdout).toContain(`${CONFIG}: nothing to change`);
      expect(await configText()).toBe(written);
    });

    it("keeps a deeper indentation outside the entry as it is", async () => {
      const DEEP = `app:
    name:   Pebble
targets:
    # Drafts for review, never posts.
    -   plugin: folder
        dir:   out

    -   plugin: publer
        id: social
outputs:
    bundle_dir:   releases
`;
      await writeFile(join(cwd, CONFIG), DEEP);
      const result = await channels(
        ["social", "--write"],
        service(SERVICES.publer as Answer).fetch,
      );
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(await configText()).toBe(
        DEEP.replace(
          `        id: social
`,
          `        id: social
        workspace_id: 66f0pebblews
        channels:
          x: 66f0pebblex
          linkedin: 66f0pebbleli
`,
        ),
      );
    });

    it("replaces the file in one step: no stray file, same mode, a link stays a link", async () => {
      const real = join(cwd, "shared.yaml");
      await writeFile(real, "app:\n  name: Pebble\ntargets:\n  - plugin: publer\n");
      await chmod(real, 0o600);
      await symlink(real, join(cwd, CONFIG));
      const result = await channels(
        ["publer", "--write"],
        service(SERVICES.publer as Answer).fetch,
      );
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect((await readdir(cwd)).sort()).toEqual([CONFIG, "shared.yaml"]);
      expect((await lstat(join(cwd, CONFIG))).isSymbolicLink()).toBe(true);
      expect((await stat(real)).mode & 0o777).toBe(0o600);
      expect(await readFile(real, "utf8")).toContain("workspace_id: 66f0pebblews");
    });

    it("refuses when the entry is no longer the one the listing was made for", async () => {
      const first = "  - plugin: publer\n    id: social\n";
      const second = "  - plugin: publer\n    id: labs\n    api_key_env: LABS_API_KEY\n";
      await config(first + second);
      // The two entries change places while the service is being asked.
      const swapped = service((url, body) => (SERVICES.publer as Answer)(url, body));
      const fetch = (async (...request: Parameters<typeof globalThis.fetch>) => {
        await config(second + first);
        return swapped.fetch(...request);
      }) as typeof globalThis.fetch;
      const before = await configText();
      const result = await channels(["social", "--write"], fetch);
      expect(before).toContain("id: social\n  - plugin: publer\n    id: labs");
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        "the target's entry changed in the config file. Run the command again. Nothing was written.",
      );
      expect(await configText()).toBe(`app:\n  name: Pebble\ntargets:\n${second}${first}`);

      // The same place and id, but another key variable: the listing was not made with it.
      await config(first);
      const rekeyed = (async (...request: Parameters<typeof globalThis.fetch>) => {
        await config(`${first}    api_key_env: LABS_API_KEY\n`);
        return swapped.fetch(...request);
      }) as typeof globalThis.fetch;
      const other = await channels(["social", "--write"], rekeyed);
      expect(other.code).toBe(2);
      expect(other.stderr).toContain("the target's entry changed in the config file.");
      expect(await configText()).not.toContain("workspace_id");

      // And a setting the group does not carry, such as the address the listing was read from.
      const mixpost = `  - plugin: mixpost\n    host: ${MIXPOST}\n`;
      await config(mixpost);
      const answers = service(SERVICES.mixpost as Answer);
      const moved = (async (...request: Parameters<typeof globalThis.fetch>) => {
        await config(mixpost.replace("mixpost.pebble", "other.pebble"));
        return answers.fetch(...request);
      }) as typeof globalThis.fetch;
      const elsewhere = await channels(["mixpost", "--write"], moved);
      expect(elsewhere.code).toBe(2);
      expect(elsewhere.stderr).toContain("the target's entry changed in the config file.");
      expect(await configText()).not.toContain("channels");
    });

    it("refuses a JSON config, and says to add the ids by hand", async () => {
      const file = join(cwd, "justshipped.config.json");
      const text = JSON.stringify({ app: { name: "Pebble" }, targets: [{ plugin: "publer" }] });
      await writeFile(file, text);
      const result = await channels(
        ["publer", "--write"],
        service(SERVICES.publer as Answer).fetch,
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("--write edits a YAML config file only");
      expect(result.stderr).toContain("Nothing was written.");
      expect(result.stdout).toContain("66f0pebblex");
      expect(await readFile(file, "utf8")).toBe(text);
    });

    it("refuses to choose between several groups", async () => {
      await config("  - plugin: publer\n");
      const before = await configText();
      const { fetch } = service((url) =>
        url.pathname.endsWith("/workspaces")
          ? [
              { id: "66f0pebblews", name: "Pebble" },
              { id: "66f0labsws", name: "Pebble Labs" },
            ]
          : recorded("publer", "accounts"),
      );
      const result = await channels(["publer", "--write"], fetch);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        "--write cannot choose between 2 groups. Set `workspace_id` on the entry",
      );
      expect(printedYaml(result.stdout)).toHaveLength(2);
      expect(await configText()).toBe(before);
    });

    it("refuses when the entry would not pass the plugin's settings", async () => {
      // `twitter` is not a platform Typefully's `channels` takes.
      await config("  - plugin: typefully\n    channels: { x: twitter }\n");
      const before = await configText();
      const result = await channels(
        ["typefully", "--write"],
        service(SERVICES.typefully as Answer).fetch,
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("would not pass the typefully plugin's settings check");
      expect(await configText()).toBe(before);
    });
  });

  it("explains a target that cannot list, and sends nothing", async () => {
    await config(
      "  - plugin: folder\n    dir: out\n  - plugin: exec\n    id: notes\n    command: [pebble-notes]\n",
    );
    const { fetch, sent } = service(() => 500);
    const folder = await channels(["folder"], fetch);
    expect(folder.code).toBe(1);
    expect(folder.stderr).toContain(
      "folder cannot list channels: the folder plugin has no channel listing (these do: buffer, mixpost, postiz, publer, typefully)",
    );
    const exec = await channels(["notes"], fetch);
    expect(exec.code).toBe(1);
    expect(exec.stderr).toContain("the exec protocol, which does not carry the listing");
    const unknown = await channels(["nowhere"], fetch);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('no target "nowhere" in justshipped.config.yaml');
    expect(unknown.stderr).toContain("Configured targets: folder, notes.");
    const none = await channels([], fetch);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("Name the target");
    expect(sent).toEqual([]);
  });
});
