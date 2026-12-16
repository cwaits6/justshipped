// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { MAX_COMMAND_BODY, parseApproveCommands } from "./pr-commands";

describe("parseApproveCommands", () => {
  it("reads the pieces a command line names, once each, in lower case", () => {
    expect(
      parseApproveCommands(
        "Looks good.\n/justshipped approve changelog social-bluesky\n  /JustShipped Approve CHANGELOG post  \n",
      ),
    ).toEqual({
      found: true,
      pieces: ["changelog", "social-bluesky", "post"],
      malformed: 0,
      tooLong: false,
    });
  });

  it("finds nothing in a body with no command", () => {
    for (const body of ["", "Ship it!", "use /justshipped approve changelog inline", null, 42]) {
      expect(parseApproveCommands(body)).toMatchObject({ found: false, pieces: [], malformed: 0 });
    }
  });

  it("skips quoted lines and fenced code", () => {
    const body = [
      "> /justshipped approve changelog",
      "```",
      "/justshipped approve post",
      "```",
      "~~~",
      "/justshipped approve email",
      "~~~",
    ].join("\n");
    expect(parseApproveCommands(body)).toMatchObject({ found: false, pieces: [], malformed: 0 });
  });

  it("skips the lines a quote runs on to, until a blank line ends it", () => {
    const body = ["> Example command:", "/justshipped approve changelog"].join("\n");
    expect(parseApproveCommands(body)).toMatchObject({ found: false, pieces: [] });
    const ended = [
      "> Example command:",
      "/justshipped approve changelog",
      "",
      "/justshipped approve post",
    ];
    expect(parseApproveCommands(ended.join("\n")).pieces).toEqual(["post"]);
    for (const blank of ["    ", "\t"]) {
      const spaced = ["> Example", blank, "/justshipped approve post"];
      expect(parseApproveCommands(spaced.join("\n")).pieces).toEqual(["post"]);
    }
    const emptied = ["> Earlier text", ">", "/justshipped approve post"];
    expect(parseApproveCommands(emptied.join("\n")).pieces).toEqual(["post"]);
    const code = ["    > example", "/justshipped approve post"];
    expect(parseApproveCommands(code.join("\n")).pieces).toEqual(["post"]);
    const fenced = ["> Quoted", "```", "/justshipped approve changelog", "```"];
    expect(parseApproveCommands(fenced.join("\n"))).toMatchObject({ found: false, pieces: [] });
  });

  it("skips indented code, and still reads a command indented less than four spaces", () => {
    for (const body of ["    /justshipped approve changelog", "\t/justshipped approve changelog"]) {
      expect(parseApproveCommands(body)).toMatchObject({ found: false, pieces: [], malformed: 0 });
    }
    expect(parseApproveCommands("   /justshipped approve post").pieces).toEqual(["post"]);
    const indentedFence = ["    ```", "/justshipped approve post"];
    expect(parseApproveCommands(indentedFence.join("\n")).pieces).toEqual(["post"]);
  });

  it("closes a fence only on a matching fence: same character, as long, nothing after", () => {
    for (const inner of ["```", "~~~~", "````text"]) {
      const body = ["````", inner, "/justshipped approve changelog", "````"].join("\n");
      expect(parseApproveCommands(body)).toMatchObject({ found: false, pieces: [] });
    }
    const after = ["~~~", "/justshipped approve post", "~~~~~", "/justshipped approve changelog"];
    expect(parseApproveCommands(after.join("\n")).pieces).toEqual(["changelog"]);
  });

  it("refuses a line that is anything but the fixed grammar, and reads nothing from it", () => {
    const attempts = [
      "/justshipped approve changelog; rm -rf /",
      "/justshipped approve $(curl https://pebble.example.com)",
      "/justshipped approve ../../etc/passwd",
      "/justshipped approve [changelog](https://pebble.example.com)",
      "/justshipped approve `changelog`",
      "/justshipped approve",
      "/justshipped reject changelog",
      "/justshipped",
      `/justshipped approve ${Array.from({ length: 33 }, (_, i) => `p${i}`).join(" ")}`,
      `/justshipped approve ${"a".repeat(65)}`,
      "/justshipped approve -changelog",
    ];
    for (const line of attempts) {
      expect(parseApproveCommands(line)).toEqual({
        found: false,
        pieces: [],
        malformed: 1,
        tooLong: false,
      });
    }
  });

  it("keeps a well-formed line beside a malformed one", () => {
    expect(
      parseApproveCommands("/justshipped approve changelog\n/justshipped approve ../x"),
    ).toEqual({ found: true, pieces: ["changelog"], malformed: 1, tooLong: false });
  });

  it("does not read an over-long body at all", () => {
    const body = `/justshipped approve changelog\n${"x".repeat(MAX_COMMAND_BODY)}`;
    expect(parseApproveCommands(body)).toEqual({
      found: false,
      pieces: [],
      malformed: 0,
      tooLong: true,
    });
  });

  it("reads a revision named at the end of the line", () => {
    expect(parseApproveCommands("/justshipped approve changelog post rev=1a2b3c4")).toEqual({
      found: true,
      pieces: ["changelog", "post"],
      malformed: 0,
      tooLong: false,
      revision: "1a2b3c4",
    });
    const full = "0123456789abcdef0123456789abcdef01234567";
    expect(parseApproveCommands(`/justshipped approve changelog rev=${full}`).revision).toBe(full);
    // Another line without one, or with the same one, approves at that revision too.
    expect(
      parseApproveCommands(
        "/justshipped approve changelog rev=1a2b3c4\n/justshipped approve post\n/justshipped approve email rev=1a2b3c4",
      ),
    ).toMatchObject({ pieces: ["changelog", "post", "email"], revision: "1a2b3c4", malformed: 0 });
    expect(parseApproveCommands("/justshipped approve changelog")).not.toHaveProperty("revision");
  });

  it("refuses a revision of the wrong length, in upper case, not hex, or not last", () => {
    for (const line of [
      "/justshipped approve changelog rev=1a2b3c",
      `/justshipped approve changelog rev=${"a".repeat(41)}`,
      "/justshipped approve changelog rev=1A2B3C4",
      "/justshipped approve changelog rev=1a2b3g4",
      "/justshipped approve changelog rev=",
      "/justshipped approve changelog rev=rev=1a2b3c4",
      "/justshipped approve changelog 1a2b3c4=rev",
      "/justshipped approve rev=1a2b3c4 changelog",
      "/justshipped approve changelog rev=1a2b3c4 post",
      "/justshipped approve changelog rev=1a2b3c4 rev=1a2b3c4",
      "/justshipped approve rev=1a2b3c4",
      "/justshipped rev=1a2b3c4 approve changelog",
      "/justshipped approve changelog REV=1a2b3c4",
      "/justshipped approve changelog rev:1a2b3c4",
      "/justshipped approve changelog rev= 1a2b3c4",
    ]) {
      expect(parseApproveCommands(line)).toEqual({
        found: false,
        pieces: [],
        malformed: 1,
        tooLong: false,
      });
    }
  });

  it("refuses the @<sha> form, which the forge would read as a mention", () => {
    for (const line of [
      "/justshipped approve changelog @1a2b3c4",
      "/justshipped approve changelog post @0123456789abcdef0123456789abcdef01234567",
    ]) {
      expect(parseApproveCommands(line)).toEqual({
        found: false,
        pieces: [],
        malformed: 1,
        tooLong: false,
      });
    }
  });

  it("refuses a line that names another revision than an earlier line", () => {
    expect(
      parseApproveCommands(
        "/justshipped approve changelog rev=1a2b3c4\n/justshipped approve post rev=9f8e7d6",
      ),
    ).toEqual({
      found: true,
      pieces: ["changelog"],
      malformed: 1,
      tooLong: false,
      revision: "1a2b3c4",
    });
  });

  it("takes up to 32 names on a line", () => {
    const names = Array.from({ length: 32 }, (_, i) => `piece-${i}`);
    expect(parseApproveCommands(`/justshipped approve ${names.join(" ")}`).pieces).toEqual(names);
  });
});
