// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { localNote } from "./Rail.js";

test("the rail says text goes to the AI provider unless it runs on this computer", () => {
  expect(localNote("anthropic")).toMatch(/goes to your AI provider/);
  expect(localNote("claude-code")).toMatch(/goes to your AI provider/);
  expect(localNote(undefined)).toMatch(/goes to your AI provider/);
  expect(localNote("ollama")).toBe(
    "Runs on this computer, AI included. Nothing is posted until you share.",
  );
});
