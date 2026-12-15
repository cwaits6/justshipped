// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { observedLogger, type RunStage, stageLabel, startStage } from "./observer";

describe("stageLabel", () => {
  it("says each stage in fixed words, with a count when there is one", () => {
    expect(stageLabel({ stage: "classify", count: 12 })).toBe("Sorting 12 changes...");
    expect(stageLabel({ stage: "classify", count: 1 })).toBe("Sorting 1 change...");
    expect(stageLabel({ stage: "classify" })).toBe("Sorting the changes...");
    expect(stageLabel({ stage: "group", count: 9 })).toBe("Grouping 9 changes...");
    expect(stageLabel({ stage: "write", count: 15 })).toBe("Writing 15 items...");
    expect(stageLabel({ stage: "write" })).toBe("Writing the notes...");
    expect(stageLabel({ stage: "languages", count: 2 })).toBe("Translating into 2 languages...");
  });

  it("has words for every stage, and never shows a count that is not a whole number", () => {
    const stages: RunStage[] = [
      "collect",
      "read",
      "classify",
      "group",
      "write",
      "images",
      "languages",
      "versions",
      "requesters",
      "docs",
      "clips",
      "claims",
      "bundle",
    ];
    for (const stage of stages) {
      expect(stageLabel({ stage })).toMatch(/^[A-Z][a-z ]+\.\.\.$/);
      expect(stageLabel({ stage, count: Number.NaN })).toBe(stageLabel({ stage }));
      expect(stageLabel({ stage, count: -1 })).toBe(stageLabel({ stage }));
    }
  });
});

describe("startStage and observedLogger", () => {
  it("tell the observer, and go on when it throws", () => {
    const seen: unknown[] = [];
    startStage({ stage: (event) => seen.push(event) }, "write", 3);
    startStage({ stage: (event) => seen.push(event) }, "bundle");
    startStage(undefined, "write");
    startStage(
      {
        stage: () => {
          throw new Error("the reporter broke");
        },
      },
      "write",
    );
    expect(seen).toEqual([{ stage: "write", count: 3 }, { stage: "bundle" }]);
  });

  it("send warnings to warn and quieter lines to the observer", () => {
    const warned: string[] = [];
    const logged: string[] = [];
    const logger = observedLogger((message) => warned.push(message), {
      log: (level, message) => logged.push(`${level}: ${message}`),
    });
    logger.debug("a");
    logger.info("b");
    logger.warn("c");
    logger.error("d");
    expect(logged).toEqual(["debug: a", "info: b"]);
    expect(warned).toEqual(["c", "d"]);
    const silent = observedLogger(() => {}, undefined);
    expect(() => silent.debug("dropped")).not.toThrow();
  });
});
