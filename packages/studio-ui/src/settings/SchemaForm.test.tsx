// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TICKETS_SCHEMA } from "../testing/fixtures.js";
import { SchemaForm } from "./SchemaForm.js";
import { type Plain, validate } from "./schema.js";

afterEach(cleanup);

const START: Plain = {
  project: "pebble",
  page_size: 20,
  include_drafts: false,
  state: "open",
  labels: ["bug", "feature"],
  token_env: "PEBBLE_TICKETS_TOKEN",
  retry: { attempts: 2 },
};

/** Holds the value as the settings screen does, and shows the problems with it at the fields. */
function Harness({ start, onValue }: { start: Plain; onValue: (value: Plain) => void }) {
  const [value, setValue] = useState(start);
  const errors = Object.fromEntries(
    validate(TICKETS_SCHEMA, value, "sources.0").map((issue) => [issue.path, issue.message]),
  );
  return (
    <SchemaForm
      schema={TICKETS_SCHEMA}
      value={value}
      onChange={(next) => {
        setValue(next);
        onValue(next);
      }}
      path="sources.0"
      errors={errors}
      envStatus={{ PEBBLE_TICKETS_TOKEN: true, PEBBLE_OTHER_TOKEN: false }}
    />
  );
}

function setup(start: Plain = START) {
  const onValue = vi.fn<(value: Plain) => void>();
  render(<Harness start={start} onValue={onValue} />);
  return { user: userEvent.setup(), latest: () => onValue.mock.lastCall?.[0] };
}

test("every kind of field shows its value under its label", () => {
  setup();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Project (required)" }).value).toBe(
    "pebble",
  );
  expect(screen.getByRole<HTMLInputElement>("spinbutton", { name: "Page size" }).value).toBe("20");
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Include drafts" }).checked).toBe(
    false,
  );
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "State" }).value).toBe("open");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Labels" }).value).toBe(
    "bug\nfeature",
  );
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Token env" }).value).toBe(
    "PEBBLE_TICKETS_TOKEN",
  );
  const retry = within(screen.getByRole("group", { name: "Retry" }));
  expect(
    retry.getByRole<HTMLInputElement>("spinbutton", { name: "Attempts (required)" }).value,
  ).toBe("2");
  expect(screen.getByText("Mapping: edit this setting in the config file.")).toBeTruthy();
});

test("editing each kind of field gives back the edited settings", async () => {
  const { user, latest } = setup();
  const project = screen.getByRole("textbox", { name: "Project (required)" });
  await user.clear(project);
  await user.type(project, "pebble-app");
  const size = screen.getByRole("spinbutton", { name: "Page size" });
  await user.clear(size);
  await user.type(size, "75");
  await user.click(screen.getByRole("checkbox", { name: "Include drafts" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "State" }), "all");
  await user.type(screen.getByRole("textbox", { name: "Labels" }), "\nchore\n");
  const token = screen.getByRole("textbox", { name: "Token env" });
  await user.clear(token);
  await user.type(token, "PEBBLE_OTHER_TOKEN");
  const retry = within(screen.getByRole("group", { name: "Retry" }));
  await user.type(retry.getByRole("textbox", { name: "Backoff" }), "slow");
  const attempts = retry.getByRole("spinbutton", { name: "Attempts (required)" });
  await user.clear(attempts);
  await user.type(attempts, "5");

  expect(latest()).toEqual({
    project: "pebble-app",
    page_size: 75,
    include_drafts: true,
    state: "all",
    labels: ["bug", "feature", "chore"],
    token_env: "PEBBLE_OTHER_TOKEN",
    retry: { attempts: 5, backoff: "slow" },
  });
});

test("a cleared optional setting is left out, and an emptied group with it", async () => {
  const { user, latest } = setup();
  await user.clear(screen.getByRole("spinbutton", { name: "Page size" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "State" }), "");
  await user.clear(
    within(screen.getByRole("group", { name: "Retry" })).getByRole("spinbutton", {
      name: "Attempts (required)",
    }),
  );
  const value = latest() ?? {};
  expect(Object.keys(value).sort()).toEqual(["include_drafts", "labels", "project", "token_env"]);
});

test("a problem is shown at its field and tied to the control", async () => {
  const { user } = setup();
  const project = screen.getByRole("textbox", { name: "Project (required)" });
  expect(project.getAttribute("aria-invalid")).toBeNull();
  await user.clear(project);
  expect(project.getAttribute("aria-invalid")).toBe("true");
  const describedBy = project.getAttribute("aria-describedby") ?? "";
  expect(document.getElementById(describedBy)?.textContent).toBe("This is required.");

  const size = screen.getByRole("spinbutton", { name: "Page size" });
  await user.clear(size);
  await user.type(size, "500");
  expect(size.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(size.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "This must be 100 or less.",
  );
  await user.clear(size);
  await user.type(size, "50");
  expect(size.getAttribute("aria-invalid")).toBeNull();
  expect(screen.queryByText("This must be 100 or less.")).toBeNull();
});

test("an env field shows the variable's name and whether it is set", async () => {
  const { user } = setup();
  const token = screen.getByRole("textbox", { name: "Token env" });
  const badge = () =>
    (token.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
  expect(badge()).toContain("PEBBLE_TICKETS_TOKEN: set");
  await user.clear(token);
  // With no name given, the plugin's default name is the one in use.
  expect(badge()).toContain("PEBBLE_TICKETS_TOKEN: set");
  await user.type(token, "PEBBLE_OTHER_TOKEN");
  expect(badge()).toContain("PEBBLE_OTHER_TOKEN: not set");
  await user.type(token, "_2");
  expect(badge()).toContain("PEBBLE_OTHER_TOKEN_2: checked after saving");
  expect(token.getAttribute("type")).toBe("text");
});
