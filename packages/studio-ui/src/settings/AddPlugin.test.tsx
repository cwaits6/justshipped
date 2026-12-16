// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { config, PLUGINS } from "../testing/fixtures.js";
import { Settings } from "./Settings.js";

vi.mock("../api.js", async (original) => {
  const actual = await original<typeof import("../api.js")>();
  return {
    ApiError: actual.ApiError,
    getConfig: vi.fn(),
    getPlugins: vi.fn(),
    getEnvStatus: vi.fn(),
    patchConfig: vi.fn(),
    addPlugin: vi.fn(),
    getVoice: vi.fn(),
    learnVoice: vi.fn(),
    saveVoice: vi.fn(),
  };
});

const HOOK_SCHEMA = {
  type: "object",
  properties: {
    url: { type: "string", format: "uri" },
    secret_env: { type: "string" },
  },
  required: ["url"],
};

const plugins: api.PluginInfo[] = [
  ...PLUGINS.map((plugin) => ({ ...plugin, addable: plugin.kind === "source" })),
  { id: "webhook", kind: "target", addable: true, settingsSchema: HOOK_SCHEMA },
  // Listed by the server but not addable: never offered.
  { id: "pebble-npm-target", kind: "target", addable: false, settingsSchema: HOOK_SCHEMA },
];

const announce = vi.fn();

beforeEach(() => {
  vi.mocked(api.getConfig).mockResolvedValue(config());
  vi.mocked(api.getPlugins).mockResolvedValue(plugins);
  vi.mocked(api.getEnvStatus).mockResolvedValue({});
  vi.mocked(api.getVoice).mockResolvedValue({
    path: "justshipped.voice.md",
    text: null,
    warnings: [],
  });
  const added = config();
  added.targets = [{ plugin: "webhook", url: "https://hooks.pebble.example.com/one" }];
  vi.mocked(api.addPlugin).mockResolvedValue(added);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function openTargets() {
  const user = userEvent.setup();
  render(<Settings announce={announce} />);
  await screen.findByRole("textbox", { name: "App name" });
  const targets = within(screen.getByRole("region", { name: "Places to share" }));
  await user.click(targets.getByRole("button", { name: "Add a place to share" }));
  return { user, targets };
}

test("offers only addable plugins of the list's kind", async () => {
  const { targets } = await openTargets();
  const picker = targets.getByRole("combobox", { name: "Plugin" });
  const options = within(picker)
    .getAllByRole("option")
    .map((option) => option.textContent);
  expect(options).toEqual(["Choose one…", "webhook"]);
});

test("adds a target with its settings and an env var name, and lists it", async () => {
  const { user, targets } = await openTargets();
  await user.selectOptions(targets.getByRole("combobox", { name: "Plugin" }), "webhook");
  await user.type(
    targets.getByRole("textbox", { name: /^Url/ }),
    "https://hooks.pebble.example.com/one",
  );
  await user.type(targets.getByRole("textbox", { name: /^Secret env/ }), "PEBBLE_HOOK_SECRET");
  await user.click(targets.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(api.addPlugin).toHaveBeenCalledWith({
      kind: "target",
      plugin: "webhook",
      settings: { url: "https://hooks.pebble.example.com/one", secret_env: "PEBBLE_HOOK_SECRET" },
    }),
  );
  expect(await targets.findByRole("group", { name: "webhook" })).toBeTruthy();
  expect(api.patchConfig).not.toHaveBeenCalled();
});

test("shows the server's refusal and adds nothing", async () => {
  vi.mocked(api.addPlugin).mockRejectedValue(
    new api.ApiError(
      400,
      "These settings cannot be saved: secret_env: name an environment variable",
      [
        {
          path: "secret_env",
          message: "name an environment variable, such as PEBBLE_TOKEN, not its value",
        },
      ],
    ),
  );
  const { user, targets } = await openTargets();
  await user.selectOptions(targets.getByRole("combobox", { name: "Plugin" }), "webhook");
  await user.type(
    targets.getByRole("textbox", { name: /^Url/ }),
    "https://hooks.pebble.example.com/one",
  );
  await user.type(targets.getByRole("textbox", { name: /^Secret env/ }), "PEBBLE_HOOK_SECRET");
  await user.click(targets.getByRole("button", { name: "Add" }));
  expect((await targets.findByRole("alert")).textContent).toContain("cannot be saved");
  expect(targets.getByText(/name an environment variable, such as PEBBLE_TOKEN/)).toBeTruthy();
  expect(targets.queryByRole("group", { name: "webhook" })).toBeNull();
});
