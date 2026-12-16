// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildScript, searchScriptPath } from "../scripts/gen-script";
import { SITE_SEARCH_SCRIPT } from "./index";

// The shape `justshipped site` writes for an index with search (see core's pages.ts).
function release(version: string, month: string, items: string[]): string {
  const list = items.length === 0 ? "" : `<ul class="items">\n${items.join("\n")}\n</ul>`;
  return `<li data-version="${version}" data-month="${month}">
<article>
<h2><a href="releases/${version}/index.html">Pebble ${version}</a></h2>
<p class="meta"><time datetime="${month}-02">${month}</time></p>
${list}
</article>
</li>`;
}

const ITEMS = {
  freeze:
    '<li data-areas="streaks"><strong>Streak freeze</strong><span class="summary">Pause a streak on a day off.</span></li>',
  export:
    '<li data-areas="calendar streaks"><strong>Calendar export</strong><span class="summary">Send your streaks to a calendar.</span></li>',
  sync: '<li data-areas="sync"><strong>Sync rework</strong><span class="summary">Habits sync in seconds.</span></li>',
  start: "<li><strong>Faster start</strong></li>",
  sounds: '<li data-areas="reminders"><strong>Reminder sounds &lt;img src=x&gt;</strong></li>',
  view: '<li data-areas="calendar"><strong>Calendar view</strong></li>',
};

const RELEASES = [
  release("2.1.0", "2026-10", [ITEMS.freeze, ITEMS.export]),
  release("2.0.0", "2026-10", [ITEMS.sync, ITEMS.start]),
  release("1.10.0", "2026-09", [ITEMS.sounds]),
  release("1.9.0", "2026-08", [ITEMS.view]),
  release("1.1.0", "2026-08", []),
];

function page(filters = "area version month", releases = RELEASES): string {
  return `<h1>Pebble release notes</h1>
<ol class="releases" data-search data-filters="${filters}">
${releases.join("\n")}
</ol>
<template class="search-areas"><span data-area="streaks">Streaks</span><span data-area="calendar">Calendar</span><span data-area="sync">Sync</span></template>`;
}

const innerHtml = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "innerHTML",
) as PropertyDescriptor;
const calls: string[] = [];

beforeAll(() => {
  document.documentElement.setAttribute("lang", "en");
  globalThis.fetch = vi.fn(async () => {
    calls.push("fetch");
    return new Response("");
  }) as unknown as typeof fetch;
  globalThis.XMLHttpRequest = vi.fn(() => {
    calls.push("xhr");
  }) as unknown as typeof XMLHttpRequest;
  Object.defineProperty(navigator, "sendBeacon", {
    value: () => {
      calls.push("beacon");
      return true;
    },
    configurable: true,
  });
  for (const storage of [localStorage, sessionStorage]) {
    vi.spyOn(storage, "setItem").mockImplementation(() => {
      calls.push("storage");
    });
  }
});

beforeEach(() => {
  calls.length = 0;
});

afterEach(() => {
  Object.defineProperty(Element.prototype, "innerHTML", innerHtml);
  document.body.replaceChildren();
  history.replaceState(null, "", "/changelog/index.html");
});

/** Puts the page at `address`, then runs the script as its `<script src>` would. */
function load(address = "", filters?: string, releases?: string[]) {
  history.replaceState(null, "", `/changelog/index.html${address}`);
  innerHtml.set?.call(document.body, page(filters, releases));
  // The script only ever sets text: any HTML parsing API is a trap from here on.
  const trap = () => {
    throw new Error("The search parsed text as HTML");
  };
  Object.defineProperty(Element.prototype, "innerHTML", {
    set: trap,
    get: () => "",
    configurable: true,
  });
  new Function(SITE_SEARCH_SCRIPT)();
  const form = document.querySelector("form.search") as HTMLFormElement;
  return {
    form,
    query: document.getElementById("search-q") as HTMLInputElement,
    select: (filter: string) =>
      document.getElementById(`search-${filter}`) as HTMLSelectElement | null,
    status: document.querySelector(".search-status") as HTMLElement,
    clear: document.querySelector(".search-clear") as HTMLButtonElement,
  };
}

/** The versions shown, and per version the titles of its items shown. */
function shown(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const li of document.querySelectorAll<HTMLElement>("ol.releases > li")) {
    if (li.hidden) continue;
    out[li.dataset.version as string] = Array.from(li.querySelectorAll<HTMLElement>(".items > li"))
      .filter((item) => !item.hidden)
      .map((item) => item.querySelector("strong")?.textContent ?? "");
  }
  return out;
}

function choose(select: HTMLSelectElement | null, value: string) {
  if (select === null) throw new Error("no such filter");
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const ALL = {
  "2.1.0": ["Streak freeze", "Calendar export"],
  "2.0.0": ["Sync rework", "Faster start"],
  "1.10.0": ["Reminder sounds <img src=x>"],
  "1.9.0": ["Calendar view"],
  "1.1.0": [],
};

describe("the site's search script", () => {
  it("is the file it is generated from, small, and carries the shared area rules once", () => {
    expect(SITE_SEARCH_SCRIPT).toBe(buildScript(searchScriptPath));
    expect(readFileSync(searchScriptPath, "utf8")).toContain("// @include areas.js");
    expect(SITE_SEARCH_SCRIPT.match(/function listOf\(/g)).toHaveLength(1);
    expect(SITE_SEARCH_SCRIPT.match(/function touches\(/g)).toHaveLength(1);
    expect(gzipSync(SITE_SEARCH_SCRIPT).byteLength).toBeLessThan(6 * 1024);
    expect(SITE_SEARCH_SCRIPT.startsWith("// SPDX-License-Identifier: Apache-2.0\n")).toBe(true);
  });

  it("loads nothing, keeps nothing and never parses text as HTML", () => {
    const code = SITE_SEARCH_SCRIPT.split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n");
    for (const banned of [
      "import ",
      "import(",
      "fetch",
      "XMLHttpRequest",
      "sendBeacon",
      "WebSocket",
      "EventSource",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "cookie",
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "DOMParser",
      "eval(",
      "Function(",
      "setTimeout(",
      ".style",
      "http:",
      "https:",
      "location.assign",
      "location.href =",
      "pushState",
    ]) {
      expect(code, banned).not.toContain(banned);
    }
  });

  it("does nothing on a page without a searchable list", () => {
    innerHtml.set?.call(document.body, '<h1>Pebble 2.1.0</h1><ul class="items"><li>x</li></ul>');
    new Function(SITE_SEARCH_SCRIPT)();
    expect(document.querySelector("form")).toBeNull();
  });
});

describe("the changelog site's search", () => {
  it("adds labelled, native controls and a polite live region before the list", () => {
    const { form, query, select, status, clear } = load();
    expect(form.getAttribute("role")).toBe("search");
    expect(form.getAttribute("aria-label")).toBe("Search releases");
    expect(form.nextElementSibling).toBe(status);
    expect(status.nextElementSibling?.matches("ol.releases")).toBe(true);
    const controls = Array.from(form.querySelectorAll("input, select, button"));
    expect(controls.map((node) => node.id || node.textContent)).toEqual([
      "search-q",
      "search-area",
      "search-version",
      "search-month",
      "Clear",
    ]);
    for (const control of controls.filter((node) => node.id !== "")) {
      const label = form.querySelector(`label[for="${control.id}"]`);
      expect(label?.textContent, control.id).toBeTruthy();
    }
    expect(query.type).toBe("search");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("5 releases");
    expect(clear.hidden).toBe(true);
    const options = (filter: string) =>
      Array.from(select(filter)?.options ?? []).map((option) => [option.value, option.text]);
    expect(options("area")).toEqual([
      ["", "All areas"],
      ["streaks", "Streaks"],
      ["calendar", "Calendar"],
      ["sync", "Sync"],
      ["reminders", "reminders"],
    ]);
    expect(options("version")).toEqual([
      ["", "All versions"],
      ["2", "2.x"],
      ["1", "1.x"],
    ]);
    expect(options("month")).toEqual([
      ["", "All months"],
      ["2026-10", "October 2026"],
      ["2026-09", "September 2026"],
      ["2026-08", "August 2026"],
    ]);
    expect(shown()).toEqual(ALL);
  });

  it("filters by area with the widget's rule, and puts the choice in the address", () => {
    const { select, status, clear } = load();
    choose(select("area"), "calendar");
    expect(shown()).toEqual({ "2.1.0": ["Calendar export"], "1.9.0": ["Calendar view"] });
    expect(status.textContent).toBe("2 of 5 releases match");
    expect(clear.hidden).toBe(false);
    expect(location.search).toBe("?area=calendar");
    expect(location.pathname).toBe("/changelog/index.html");
  });

  it("filters by release line and by month", () => {
    const { select } = load();
    choose(select("version"), "1");
    expect(Object.keys(shown())).toEqual(["1.10.0", "1.9.0", "1.1.0"]);
    choose(select("month"), "2026-08");
    expect(Object.keys(shown())).toEqual(["1.9.0", "1.1.0"]);
    expect(location.search).toBe("?version=1&month=2026-08");
    choose(select("version"), "");
    choose(select("month"), "2026-10");
    expect(Object.keys(shown())).toEqual(["2.1.0", "2.0.0"]);
  });

  it("searches titles and summaries, every word, in any case", () => {
    const { query, status } = load();
    type(query, "CALENDAR");
    expect(shown()).toEqual({ "2.1.0": ["Calendar export"], "1.9.0": ["Calendar view"] });
    type(query, "streaks seconds");
    expect(shown()).toEqual({});
    expect(status.textContent).toBe("No release matches. Try fewer words or clear the filters.");
    type(query, "day off");
    expect(shown()).toEqual({ "2.1.0": ["Streak freeze"] });
    // A release's title matching shows the whole release.
    type(query, "pebble 2.0.0");
    expect(shown()).toEqual({ "2.0.0": ["Sync rework", "Faster start"] });
    expect(location.search).toBe("?q=pebble+2.0.0");
  });

  it("still searches when the site's language is a valid tag Intl does not know", () => {
    document.documentElement.setAttribute("lang", "en-abc");
    try {
      const { query, select } = load();
      expect(select("month")?.options.length).toBeGreaterThan(1);
      type(query, "CALENDAR");
      expect(shown()).toEqual({ "2.1.0": ["Calendar export"], "1.9.0": ["Calendar view"] });
    } finally {
      document.documentElement.setAttribute("lang", "en");
    }
  });

  it("combines the search and the filters", () => {
    const { query, select } = load();
    choose(select("area"), "streaks");
    type(query, "freeze");
    expect(shown()).toEqual({ "2.1.0": ["Streak freeze"] });
    choose(select("month"), "2026-09");
    expect(shown()).toEqual({});
  });

  it("reads a linked view from the address on load", () => {
    const { query, select, status } = load("?area=streaks&month=2026-10&q=export");
    expect(select("area")?.value).toBe("streaks");
    expect(select("month")?.value).toBe("2026-10");
    expect(query.value).toBe("export");
    expect(shown()).toEqual({ "2.1.0": ["Calendar export"] });
    expect(status.textContent).toBe("1 of 5 releases match");
  });

  it("takes a finer release line from the address, at a dot", () => {
    const { select } = load("?version=1.1");
    expect(select("version")?.value).toBe("1.1");
    expect(Object.keys(shown())).toEqual(["1.1.0"]);
    expect(location.search).toBe("?version=1.1");
  });

  it("keeps a finer release line from the address when every release is on one line", () => {
    const oneLine = [RELEASES[2], RELEASES[4]] as string[];
    const { select, form } = load("?version=1.1", undefined, oneLine);
    expect(select("version")?.value).toBe("1.1");
    expect(Object.keys(shown())).toEqual(["1.1.0"]);
    expect(location.search).toBe("?version=1.1");
    expect(form.querySelector('label[for="search-version"]')).not.toBeNull();
    afterEachReset();
    const plain = load("", undefined, oneLine);
    expect(plain.select("version")).toBeNull();
    expect(Object.keys(shown())).toEqual(["1.10.0", "1.1.0"]);
  });

  it("shows the filters in the order the site lists them", () => {
    const { form } = load("", "month area");
    expect(Array.from(form.querySelectorAll("select")).map((node) => node.id)).toEqual([
      "search-month",
      "search-area",
    ]);
  });

  it("ignores values the page does not have, malformed or repeated, and drops them from the address", () => {
    for (const address of [
      "?area=nope",
      "?area=streaks&area=sync",
      "?month=2026-13",
      "?month=%3Cb%3E",
      "?month=2025-01",
      "?version=9",
      "?version=1.1.0.%3Cb%3E",
      "?version=",
      "?colour=red",
    ]) {
      const { select, query } = load(address);
      expect(shown(), address).toEqual(ALL);
      expect(query.value, address).toBe("");
      for (const filter of ["area", "version", "month"])
        expect(select(filter)?.value, address).toBe("");
      expect(location.search, address).toBe("");
      afterEachReset();
    }
  });

  it("caps a long search at 200 characters", () => {
    const { query } = load(`?q=${"a".repeat(500)}`);
    expect(query.value).toHaveLength(200);
  });

  it("sets text from the address and the notes only as text", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const { query, status } = load(`?q=${encodeURIComponent(hostile)}`);
    expect(query.value).toBe(hostile);
    expect(document.querySelectorAll("img")).toHaveLength(0);
    expect(status.textContent).toBe("No release matches. Try fewer words or clear the filters.");
    type(query, "<img src=x>");
    expect(shown()).toEqual({ "1.10.0": ["Reminder sounds <img src=x>"] });
    expect(document.querySelectorAll("img")).toHaveLength(0);
  });

  it("offers only the filters the site turned on, and ignores the others in the address", () => {
    const { select } = load("?area=streaks&month=2026-08", "month");
    expect(select("area")).toBeNull();
    expect(select("version")).toBeNull();
    expect(select("month")?.value).toBe("2026-08");
    expect(Object.keys(shown())).toEqual(["1.9.0", "1.1.0"]);
    expect(location.search).toBe("?month=2026-08");
    afterEachReset();
    const only = load("?area=streaks", "");
    expect(only.form.querySelectorAll("select")).toHaveLength(0);
    expect(only.query).not.toBeNull();
    expect(shown()).toEqual(ALL);
  });

  it("clears every choice and the address", () => {
    const { query, select, clear } = load("?area=sync&q=sync");
    expect(shown()).toEqual({ "2.0.0": ["Sync rework"] });
    clear.click();
    expect(query.value).toBe("");
    expect(select("area")?.value).toBe("");
    expect(shown()).toEqual(ALL);
    expect(location.search).toBe("");
    expect(document.activeElement).toBe(query);
  });

  it("keeps the form from submitting anywhere", () => {
    const { form } = load();
    const event = new Event("submit", { cancelable: true });
    form.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("calls no network, keeps nothing and sends nothing while used", () => {
    const { query, select, clear } = load("?area=streaks");
    type(query, "streak");
    choose(select("month"), "2026-10");
    clear.click();
    expect(calls).toEqual([]);
  });
});

function afterEachReset() {
  Object.defineProperty(Element.prototype, "innerHTML", innerHtml);
  document.body.replaceChildren();
  history.replaceState(null, "", "/changelog/index.html");
}
