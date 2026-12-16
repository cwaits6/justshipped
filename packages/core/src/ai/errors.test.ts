// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { CostLimitError } from "./errors";

describe("CostLimitError", () => {
  it("offers --no-ai when the text alone is over the limit", () => {
    const error = new CostLimitError(0.5, 0.25);
    expect(error.message).toContain("or run with --no-ai.");
    expect(error.message).not.toContain("voice_over");
  });

  it("names the voice-over's part when one is priced, as --no-ai still makes it", () => {
    const error = new CostLimitError(0.5, 0.25, 0.2);
    expect(error.message).toContain(
      "or leave out outputs.video.voice_over ($0.2000 of the estimate) and run with --no-ai.",
    );
  });
});
