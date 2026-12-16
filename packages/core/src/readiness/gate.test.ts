// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { assertReady, blockingFindings, checkLevel, NotReadyError, readinessStatus } from "./gate";
import type { Finding } from "./readiness";

const error: Finding = {
  id: "social-over-limit",
  severity: "error",
  message: "The Bluesky post is 412 characters; the limit is 300.",
  where: "social/bluesky.md",
};
const warning: Finding = {
  id: "top-item-no-image",
  severity: "warning",
  message: "The top item has no image.",
  where: "outputs.images",
};

describe("blockingFindings", () => {
  it("blocks on nothing when off", () => {
    expect(blockingFindings([error, warning], "off")).toEqual([]);
  });

  it("blocks on errors only at errors", () => {
    expect(blockingFindings([error, warning], "errors")).toEqual([error]);
    expect(blockingFindings([warning], "errors")).toEqual([]);
  });

  it("blocks on every finding at warnings", () => {
    expect(blockingFindings([error, warning], "warnings")).toEqual([error, warning]);
    expect(blockingFindings([warning], "warnings")).toEqual([warning]);
  });
});

describe("assertReady", () => {
  it("throws NotReadyError with only the blocking findings", () => {
    let thrown: unknown;
    try {
      assertReady([error, warning], "errors");
    } catch (caught) {
      thrown = caught;
    }
    expect(thrown).toBeInstanceOf(NotReadyError);
    expect((thrown as NotReadyError).findings).toEqual([error]);
    expect((thrown as NotReadyError).level).toBe("errors");
    expect((thrown as NotReadyError).message).toContain("Nothing was sent, pushed or deleted");
  });

  it("passes when nothing blocks", () => {
    expect(() => assertReady([warning], "errors")).not.toThrow();
    expect(() => assertReady([error, warning], "off")).not.toThrow();
    expect(() => assertReady([], "warnings")).not.toThrow();
  });
});

describe("checkLevel", () => {
  it("takes the three levels and refuses anything else", () => {
    expect(checkLevel("off")).toBe("off");
    expect(checkLevel("errors")).toBe("errors");
    expect(checkLevel("warnings")).toBe("warnings");
    expect(() => checkLevel("strict")).toThrow("--check must be one of off, errors, warnings");
  });
});

describe("readinessStatus", () => {
  it("fails on an error with fail_on errors, and passes on a warning", () => {
    expect(readinessStatus([error, warning], "errors")).toEqual({
      state: "failure",
      description: "Not ready: 1 error and 1 warning. See the preview comment.",
    });
    expect(readinessStatus([warning], "errors")).toEqual({
      state: "success",
      description: "Ready: 1 warning, none blocking.",
    });
  });

  it("fails on a warning with fail_on warnings", () => {
    expect(readinessStatus([warning], "warnings").state).toBe("failure");
  });

  it("succeeds with no findings and never carries a finding's text", () => {
    expect(readinessStatus([], "warnings")).toEqual({
      state: "success",
      description: "Ready. Nothing is missing from this launch.",
    });
    expect(readinessStatus([error], "errors").description).not.toContain("Bluesky");
    expect(readinessStatus([error], "errors").description.length).toBeLessThanOrEqual(140);
  });
});
