// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { extractJson } from "./extract-json";

describe("extractJson", () => {
  it("reads a bare value, a fenced block, and a value inside prose", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Here:\n```json\n{"a":2}\n```\n')).toEqual({ a: 2 });
    expect(extractJson('Sure. {"a":3} Done.')).toEqual({ a: 3 });
  });

  it("finds the value when prose before it has braces", () => {
    const reply = 'Note {see below}. Result: {"title":"Streak sync","importance":4}';
    expect(extractJson(reply)).toEqual({ title: "Streak sync", importance: 4 });
  });

  it("ignores brackets and escaped quotes inside strings", () => {
    expect(extractJson('x [ {"t":"a } \\" ] b"} ] y')).toEqual([{ t: 'a } " ] b' }]);
  });

  it("throws when nothing parses", () => {
    expect(() => extractJson("no json {here")).toThrow("Reply contained no JSON");
  });
});
