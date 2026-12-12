// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { shellOption, shellQuote } from "./hint";

describe("shellQuote", () => {
  it.each(["v1.0.0", "1.2.3-rc.1+build.5", "web@1.1.0", "api/v2.0.0", "build-101"])(
    "leaves the plain name %s bare",
    (name) => {
      expect(shellQuote(name)).toBe(name);
    },
  );

  it.each([
    ["$(id)", "'$(id)'"],
    ["`id`", "'`id`'"],
    ["a;b", "'a;b'"],
    ["a&b", "'a&b'"],
    ["a|b", "'a|b'"],
    ['a"b', "'a\"b'"],
    ["a!b", "'a!b'"],
    ["a b", "'a b'"],
    ["a>b", "'a>b'"],
    ["a\nb", "'a\nb'"],
    ["", "''"],
    ["it's", "'it'\\''s'"],
    ["''", "''\\'''\\'''"],
  ])("quotes %j as one word", (name, quoted) => {
    expect(shellQuote(name)).toBe(quoted);
  });
});

describe("shellOption", () => {
  it("separates the option and its value with a space", () => {
    expect(shellOption("--to", "v1.0.0")).toBe("--to v1.0.0");
    expect(shellOption("--to", "it's")).toBe("--to 'it'\\''s'");
  });

  it("attaches a value that starts with a dash, so it is not read as an option", () => {
    expect(shellOption("--to", "-rf")).toBe("--to=-rf");
    expect(shellOption("--to", "--version;x")).toBe("--to='--version;x'");
  });
});
