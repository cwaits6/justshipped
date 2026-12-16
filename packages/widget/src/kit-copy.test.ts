// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kitScriptPath, plainScript } from "../scripts/gen-script";
import { KIT_SCRIPT } from "./index";

// The shape `justshipped kit` writes for a piece (see core's kit/page.ts).
const PAGE = `<section class="piece" id="piece-1">
<h2>X post</h2>
<div class="copy" data-copy="text-1-1" data-copy-label="Copy text"></div>
<pre class="raw" id="text-1-1">Streak levels &lt;img src=x onerror="alert(1)"&gt; are here.</pre>
</section>
<div class="copy" data-copy="missing"></div>`;

function run(): void {
  new Function(KIT_SCRIPT)();
}

describe("the launch kit's copy script", () => {
  let written: string[];
  let calls: string[];

  beforeEach(() => {
    written = [];
    calls = [];
    document.body.innerHTML = PAGE;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          written.push(text);
        }),
      },
    });
    globalThis.fetch = vi.fn(async () => {
      calls.push("fetch");
      return new Response("");
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });

  it("is the source file as written", () => {
    expect(KIT_SCRIPT).toBe(plainScript(kitScriptPath));
    expect(KIT_SCRIPT).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|fetch\(|XMLHttpRequest|eval\(/,
    );
  });

  it("adds a copy button that copies the piece's text as text, and sends nothing", async () => {
    run();
    const buttons = document.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    const button = buttons[0] as HTMLButtonElement;
    expect(button.type).toBe("button");
    expect(button.textContent).toBe("Copy text");
    button.click();
    await vi.waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toBe('Streak levels <img src=x onerror="alert(1)"> are here.');
    expect(document.querySelector("img")).toBeNull();
    await vi.waitFor(() =>
      expect(document.querySelector(".copy-status")?.textContent).toBe("Copied"),
    );
    expect(calls).toEqual([]);
  });

  it("adds nothing when the browser has no clipboard", () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    run();
    expect(document.querySelectorAll("button")).toHaveLength(0);
  });
});
