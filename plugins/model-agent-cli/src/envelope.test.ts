// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { parseEnvelope } from "./envelope";

const REPLY = "Pebble now reminds you at the time you pick.";

function result(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result: REPLY,
    num_turns: 1,
    usage: { input_tokens: 5, output_tokens: 7 },
    ...extra,
  };
}

function parse(value: unknown) {
  return parseEnvelope(JSON.stringify(value));
}

describe("parseEnvelope", () => {
  it("accepts a one-turn result with no permission denials", () => {
    expect(parse(result({ num_turns: 1, permission_denials: [] }))).toEqual({
      text: REPLY,
      usage: { input: 5, output: 7 },
    });
  });

  it("accepts a result that does not report denials", () => {
    expect(parse(result()).text).toBe(REPLY);
  });

  it("refuses a result that does not say how many turns it took", () => {
    const { num_turns: _, ...noTurns } = result();

    expect(() => parse(noTurns)).toThrow(
      "The CLI output did not say how many turns the run took, so it cannot be checked for tool use",
    );
  });

  it.each([["1"], [null], [[1]], [{ value: 1 }], [true]])(
    "refuses a result whose turn count is not a number (%j)",
    (turns) => {
      expect(() => parse(result({ num_turns: turns }))).toThrow(/did not say how many turns/);
    },
  );

  it("reports the CLI's own error when a failed run does not say how many turns it took", () => {
    const failed = { type: "result", subtype: "error_during_execution", is_error: true };

    expect(() => parse(failed)).toThrow("The CLI reported an error (error_during_execution)");
  });

  it("accepts an event array with only text and no tools offered", () => {
    const events = [
      { type: "system", subtype: "init", tools: [], mcp_servers: [] },
      {
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: REPLY }] },
      },
      result({ num_turns: 1 }),
    ];

    expect(parse(events).text).toBe(REPLY);
  });

  it("refuses a result that took more than one turn", () => {
    expect(() => parse(result({ num_turns: 2 }))).toThrow(
      "Claude Code took 2 turns, which means it used a tool; this run does not allow tools",
    );
  });

  it("refuses a result with a permission denial and names the tool", () => {
    const denial = { tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "ls" } };

    expect(() => parse(result({ num_turns: 1, permission_denials: [denial] }))).toThrow(
      "Claude Code tried to use a tool (Bash), which this run does not allow",
    );
  });

  it("refuses a permission denial that does not name the tool", () => {
    expect(() => parse(result({ permission_denials: [{}] }))).toThrow(
      /tried to use a tool \(unknown\)/,
    );
  });

  it("refuses an event array in which the model called a tool", () => {
    const events = [
      { type: "system", subtype: "init", tools: [] },
      {
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Saving the notes." },
            { type: "tool_use", id: "toolu_1", name: "mcp__pebble__write", input: {} },
          ],
        },
      },
      result({ num_turns: 1 }),
    ];

    expect(() => parse(events)).toThrow(
      "Claude Code used a tool (mcp__pebble__write), which this run does not allow",
    );
  });

  it("refuses an event array that carries a tool result", () => {
    const events = [
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "done" }],
        },
      },
      result(),
    ];

    expect(() => parse(events)).toThrow("Claude Code used a tool (tool_result)");
  });

  it("refuses a server tool call", () => {
    const events = [
      {
        type: "assistant",
        message: { content: [{ type: "server_tool_use", id: "srvtoolu_1", name: "web_search" }] },
      },
      result(),
    ];

    expect(() => parse(events)).toThrow("Claude Code used a tool (web_search)");
  });

  it.each([
    ["web_fetch_tool_result"],
    ["web_search_tool_result"],
    ["code_execution_tool_result"],
    ["bash_code_execution_tool_result"],
    ["mcp_tool_result"],
  ])("refuses a %s block", (type) => {
    const events = [
      {
        type: "assistant",
        message: { content: [{ type, tool_use_id: "srvtoolu_1", content: [] }] },
      },
      result(),
    ];

    expect(() => parse(events)).toThrow(`Claude Code used a tool (${type})`);
  });

  it("reports tool use before an error the CLI reported", () => {
    const failed = { type: "result", subtype: "error_max_turns", is_error: true, num_turns: 3 };

    expect(() => parse(failed)).toThrow(/took 3 turns/);
  });

  it("caps a long tool name", () => {
    const name = "x".repeat(500);

    expect(() => parse(result({ permission_denials: [{ tool_name: name }] }))).toThrow(
      `(${"x".repeat(200)}...)`,
    );
  });
});
