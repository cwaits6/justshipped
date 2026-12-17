// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  areasPath,
  buildScript,
  buildScriptModule,
  generatedPath,
  scriptPath,
} from "../scripts/gen-script";
import { WIDGET_ELEMENT, WIDGET_SCRIPT } from "./index";

const SRC = "https://pebble.example.com/changelog/whats-new.json";
const KEY = `justshipped-whats-new:${SRC}`;
const HOSTILE = '<img src=x onerror="alert(1)"><script>alert(2)</script>';

const FEED = {
  schemaVersion: 1,
  entries: [
    {
      version: "2.1.0",
      date: "2026-06-01",
      title: "Pebble 2.1.0",
      url: "https://pebble.example.com/changelog/releases/2.1.0/",
      items: [{ title: "Streak freeze", summary: "Pause a streak on a day off.", kind: "new" }],
    },
    {
      version: "2.0.0",
      date: "2026-05-04",
      title: "Pebble 2.0.0",
      items: [{ title: "Streak levels", summary: "", kind: "new" }],
    },
    { version: "1.9.0", date: "2026-04-01", title: "Pebble 1.9.0", items: [] },
    { version: "1.8.0", date: "2026-03-01", title: "Pebble 1.8.0", items: [] },
  ],
};

let feed: unknown = FEED;
let requests: { url: string; init: RequestInit | undefined }[] = [];

beforeAll(() => {
  // The widget only ever sets text: any HTML parsing API is a trap.
  const trap = () => {
    throw new Error("The widget parsed text as HTML");
  };
  const proto = Element.prototype;
  Object.defineProperty(proto, "innerHTML", { set: trap, get: () => "" });
  Object.defineProperty(proto, "outerHTML", { set: trap, get: () => "" });
  proto.insertAdjacentHTML = trap;
  document.write = trap;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify(feed), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  // As a page's <script> tag would run it.
  new Function(WIDGET_SCRIPT)();
});

beforeEach(() => {
  feed = FEED;
  requests = [];
  localStorage.clear();
});

afterEach(() => {
  document.body.replaceChildren();
});

/** Puts a widget on the page with these attributes and waits for it to read the feed. */
async function mount(attributes: Record<string, string> = { src: SRC }) {
  const host = document.createElement(WIDGET_ELEMENT);
  for (const [name, value] of Object.entries(attributes)) host.setAttribute(name, value);
  document.body.append(host);
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  const root = host.shadowRoot as ShadowRoot;
  return {
    host,
    root,
    button: root.querySelector("button") as HTMLButtonElement,
    dot: root.querySelector(".dot") as HTMLElement,
    spoken: root.querySelector(".sr") as HTMLElement,
    panel: root.querySelector(".panel") as HTMLElement,
  };
}

describe("the widget's script", () => {
  it("is the file it is generated from", () => {
    expect(
      readFileSync(generatedPath, "utf8") === buildScriptModule(),
      "src/script.generated.ts is stale: run `bun run gen:script` in packages/widget",
    ).toBe(true);
    expect(WIDGET_SCRIPT).toBe(buildScript(scriptPath));
  });

  it("carries the area rules it shares with the site's search, once", () => {
    expect(readFileSync(scriptPath, "utf8")).toContain("// @include areas.js");
    expect(WIDGET_SCRIPT).not.toContain("@include");
    expect(WIDGET_SCRIPT.match(/function listOf\(/g)).toHaveLength(1);
    expect(WIDGET_SCRIPT.match(/function touches\(/g)).toHaveLength(1);
    expect(readFileSync(areasPath, "utf8")).toContain("function touches(");
  });

  it("is under 10 KB gzipped", () => {
    expect(gzipSync(WIDGET_SCRIPT).byteLength).toBeLessThan(10 * 1024);
  });

  it("never parses text as HTML or runs code from text", () => {
    const code = WIDGET_SCRIPT.split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n");
    for (const banned of [
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "DOMParser",
      "eval(",
      "new Function",
      "setTimeout(",
      "cookie",
      "sendBeacon",
    ]) {
      expect(code, banned).not.toContain(banned);
    }
    expect(WIDGET_SCRIPT.startsWith("// SPDX-License-Identifier: Apache-2.0\n")).toBe(true);
  });
});

describe("<justshipped-whats-new>", () => {
  it("reads the feed once, without cookies or a referrer", async () => {
    await mount();
    expect(requests).toEqual([
      { url: SRC, init: { credentials: "omit", referrerPolicy: "no-referrer" } },
    ]);
  });

  it("shows an unread dot until the panel is opened, then remembers the version", async () => {
    const { host, root, button, dot, spoken, panel } = await mount();
    expect(host.hidden).toBe(false);
    expect(dot.hidden).toBe(false);
    expect(spoken.hidden).toBe(false);
    expect(host.hasAttribute("unread")).toBe(true);
    expect(button.textContent).toBe("What's new (new)");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);

    button.click();
    expect(panel.hidden).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(dot.hidden).toBe(true);
    expect(spoken.hidden).toBe(true);
    expect(host.hasAttribute("unread")).toBe(false);
    expect(localStorage.getItem(KEY)).toBe("2.1.0");
    // Focus moves into the panel, to its heading.
    expect(root.activeElement?.tagName).toBe("H2");
  });

  it("shows no dot when the newest version was already seen", async () => {
    localStorage.setItem(KEY, "2.1.0");
    const { dot, host } = await mount();
    expect(dot.hidden).toBe(true);
    expect(host.hasAttribute("unread")).toBe(false);
  });

  it("shows the dot again when a newer version comes out", async () => {
    localStorage.setItem(KEY, "2.0.0");
    const { dot } = await mount();
    expect(dot.hidden).toBe(false);
  });

  it("lists the recent releases as text, with links only to http(s) pages", async () => {
    const { panel, button } = await mount();
    button.click();
    const sections = [...panel.querySelectorAll("section")];
    expect(sections.map((s) => s.querySelector("h3")?.textContent)).toEqual([
      "Pebble 2.1.0",
      "Pebble 2.0.0",
      "Pebble 1.9.0",
    ]);
    expect(sections[0]?.querySelector("a")?.getAttribute("href")).toBe(FEED.entries[0]?.url);
    expect(sections[1]?.querySelector("a")).toBeNull();
    // The title and the summary are separate lines, as in the changelog.
    expect(sections[0]?.querySelector("li strong")?.textContent).toBe("Streak freeze");
    expect(sections[0]?.querySelector("li .summary")?.textContent).toBe(
      "Pause a streak on a day off.",
    );
    expect(sections[1]?.querySelector("li .summary")).toBeNull();
    const time = sections[0]?.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe("2026-06-01");
    expect(time?.textContent).toBe(
      new Intl.DateTimeFormat(navigator.language, { dateStyle: "long", timeZone: "UTC" }).format(
        new Date("2026-06-01T00:00:00Z"),
      ),
    );
    const all = panel.querySelector("a.all");
    expect(all?.getAttribute("href")).toBe("https://pebble.example.com/changelog/");
    expect(all?.textContent).toBe("All releases");
  });

  it("writes dates in the page's language, keeping the ISO date for machines", async () => {
    document.documentElement.setAttribute("lang", "fr");
    try {
      const { panel, button } = await mount();
      button.click();
      const time = panel.querySelector("time");
      expect(time?.getAttribute("datetime")).toBe("2026-06-01");
      expect(time?.textContent).toBe("1 juin 2026");
    } finally {
      document.documentElement.removeAttribute("lang");
    }
    feed = {
      schemaVersion: 1,
      entries: [{ version: "1.0.0", date: "soon", title: "x", items: [] }],
    };
    const { panel } = await mount();
    expect(panel.querySelector("time")?.textContent).toBe("soon");
  });

  it("is labeled for assistive technology and closes with Escape", async () => {
    const { root, button, panel } = await mount({
      src: SRC,
      label: "Nouveautés",
      "all-label": "Toutes les versions",
      max: "1",
    });
    expect(button.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("role")).toBe("region");
    const heading = root.getElementById(panel.getAttribute("aria-labelledby") as string);
    expect(heading?.textContent).toBe("Nouveautés");
    button.click();
    expect(panel.querySelectorAll("section")).toHaveLength(1);
    expect(panel.querySelector("a.all")?.textContent).toBe("Toutes les versions");
    panel.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    expect(panel.hidden).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(root.activeElement).toBe(button);
  });

  it("closes when a click lands outside it", async () => {
    const outside = document.createElement("p");
    document.body.append(outside);
    const { button, panel } = await mount();
    button.click();
    expect(panel.hidden).toBe(false);
    outside.click();
    expect(panel.hidden).toBe(true);
  });

  it("keeps hostile text as text", async () => {
    feed = {
      schemaVersion: 1,
      entries: [
        {
          version: HOSTILE,
          date: "2026-06-01",
          title: HOSTILE,
          url: "javascript:alert(1)",
          items: [{ title: HOSTILE, summary: HOSTILE, kind: "fixed" }],
        },
      ],
    };
    const { root, panel, button } = await mount();
    button.click();
    expect(root.querySelector("img, script")).toBeNull();
    expect(panel.querySelector("a:not(.all)")).toBeNull();
    expect(panel.querySelector("h3")?.textContent).toBe(HOSTILE);
    expect(panel.querySelector("li strong")?.textContent).toBe(HOSTILE);
  });

  it("stays hidden when the feed is not one", async () => {
    for (const next of [
      { schemaVersion: 2, entries: [] },
      { schemaVersion: 0, entries: FEED.entries },
      { schemaVersion: "2", entries: FEED.entries },
      { schemaVersion: 1, entries: [] },
      "x",
    ]) {
      feed = next;
      const { host } = await mount();
      expect(host.hidden).toBe(true);
    }
  });

  it("reads nothing from a src that is not http(s)", async () => {
    const { host } = await mount({ src: "javascript:alert(1)" });
    expect(requests).toEqual([]);
    expect(host.hidden).toBe(true);
  });

  it("resolves a relative src against the page", async () => {
    await mount({ src: "/changelog/whats-new.json" });
    expect(requests[0]?.url).toBe(new URL("/changelog/whats-new.json", document.baseURI).href);
  });
});

const AREAS_FEED = {
  schemaVersion: 2,
  entries: [
    {
      version: "2.2.0",
      date: "2026-07-01",
      title: "Pebble 2.2.0",
      items: [
        { title: "Family plan", summary: "", kind: "new", areas: ["billing"] },
        { title: "Quieter reminders", summary: "", kind: "improved", areas: ["reminders"] },
        { title: "Faster start", summary: "", kind: "improved" },
        { title: "Streak freeze", summary: "", kind: "new", areas: ["streaks", "reminders"] },
      ],
    },
    {
      version: "2.1.0",
      date: "2026-06-01",
      title: "Pebble 2.1.0",
      items: [
        { title: "Invoices by email", summary: "", kind: "new", areas: ["billing"] },
        { title: "Share a habit", summary: "", kind: "new", areas: ["sharing"] },
      ],
    },
    {
      version: "2.0.0",
      date: "2026-05-04",
      title: "Pebble 2.0.0",
      items: [{ title: "Streak levels", summary: "", kind: "new", areas: ["streaks"] }],
    },
  ],
};

/** The item titles of each release the open panel shows. */
function shown(panel: HTMLElement): string[][] {
  return [...panel.querySelectorAll("section")].map((section) =>
    [...section.querySelectorAll("li strong")].map((strong) => strong.textContent ?? ""),
  );
}

describe("each person's news", () => {
  const sent: string[] = [];
  const realXhr = globalThis.XMLHttpRequest;
  const realBeacon = navigator.sendBeacon;
  const realWebSocket = globalThis.WebSocket;
  const realImageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");

  beforeEach(() => {
    feed = AREAS_FEED;
    sent.length = 0;
    // Every other way a page can send something is a trap that records it.
    globalThis.XMLHttpRequest = class {
      constructor() {
        sent.push("XMLHttpRequest");
      }
    } as unknown as typeof XMLHttpRequest;
    navigator.sendBeacon = () => {
      sent.push("sendBeacon");
      return true;
    };
    globalThis.WebSocket = class {
      constructor() {
        sent.push("WebSocket");
      }
    } as unknown as typeof WebSocket;
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true,
      set: () => void sent.push("img"),
      get: () => "",
    });
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = realXhr;
    navigator.sendBeacon = realBeacon;
    globalThis.WebSocket = realWebSocket;
    if (realImageSrc) Object.defineProperty(HTMLImageElement.prototype, "src", realImageSrc);
  });

  async function settle() {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function mounted(options: Record<string, unknown>, open = true) {
    const host = document.createElement("div");
    document.body.append(host);
    const api = (window as unknown as { WhatsNew: { mount: (el: Element, o: object) => Element } })
      .WhatsNew;
    const widget = api.mount(host, { src: SRC, ...options }) as HTMLElement;
    await settle();
    const root = widget.shadowRoot as ShadowRoot;
    const panel = root.querySelector(".panel") as HTMLElement;
    if (open) (root.querySelector("button") as HTMLButtonElement).click();
    return { widget, root, panel };
  }

  it("puts the news about the given areas first, keeping the rest in order", async () => {
    const { panel, widget } = await mounted({ areas: ["streaks", "reminders"] });
    expect(widget.parentElement?.localName).toBe("div");
    expect(shown(panel)).toEqual([
      ["Quieter reminders", "Streak freeze", "Family plan", "Faster start"],
      ["Invoices by email", "Share a habit"],
      ["Streak levels"],
    ]);
  });

  it("shows only that news with only, leaving out a release with none", async () => {
    const { panel } = await mounted({ areas: ["streaks"], only: true, max: 3 });
    expect(shown(panel)).toEqual([["Streak freeze"], ["Streak levels"]]);
  });

  it("dots only a release with news this person sees", async () => {
    localStorage.setItem(KEY, "2.1.0");
    // 2.2.0 is newer, but has nothing about sharing.
    const { widget } = await mounted({ areas: ["sharing"], only: true }, false);
    expect(widget.hasAttribute("unread")).toBe(false);
    const { widget: all } = await mounted({ areas: ["sharing"] }, false);
    expect(all.hasAttribute("unread")).toBe(true);
  });

  it("reads the areas from attributes too, and shows everything with none given", async () => {
    const { panel, host, button } = await mount({ src: SRC, areas: "billing, streaks", only: "" });
    button.click();
    expect(shown(panel)).toEqual([
      ["Family plan", "Streak freeze"],
      ["Invoices by email"],
      ["Streak levels"],
    ]);
    host.removeAttribute("areas");
    expect(shown(panel)[0]).toEqual([
      "Family plan",
      "Quieter reminders",
      "Faster start",
      "Streak freeze",
    ]);
  });

  it("stays hidden when only is set and nothing matches", async () => {
    const { widget } = await mounted({ areas: ["export"], only: true });
    expect(widget.hidden).toBe(true);
  });

  it("makes no request beyond the one feed read, whatever the areas", async () => {
    const { widget } = await mounted({ areas: ["streaks"], only: true });
    // Changing the areas sorts again from the feed already read.
    (
      window as unknown as { WhatsNew: { mount: (el: Element, o: object) => Element } }
    ).WhatsNew.mount(widget, { areas: ["billing"] });
    widget.setAttribute("only", "");
    await settle();
    expect(shown(widget.shadowRoot?.querySelector(".panel") as HTMLElement)).toEqual([
      ["Family plan"],
      ["Invoices by email"],
    ]);
    expect(requests).toEqual([
      { url: SRC, init: { credentials: "omit", referrerPolicy: "no-referrer" } },
    ]);
    expect(sent).toEqual([]);
    // Nothing about the person is kept either: only the last version seen, as before.
    expect(Object.keys(localStorage)).toEqual([KEY]);
  });

  it("still reads a version 1 file, whose items have no areas", async () => {
    feed = FEED;
    const { panel } = await mounted({ areas: ["streaks"] });
    expect(shown(panel)).toEqual([["Streak freeze"], ["Streak levels"], []]);
    feed = FEED;
    const { widget } = await mounted({ areas: ["streaks"], only: true });
    expect(widget.hidden).toBe(true);
  });

  it("still shows a later version's file, reading only the fields it knows", async () => {
    feed = { ...AREAS_FEED, schemaVersion: 4 };
    const { panel } = await mounted({ areas: ["streaks"], only: true });
    expect(shown(panel)).toEqual([["Streak freeze"], ["Streak levels"]]);
  });
});

const ROLES_FEED = {
  schemaVersion: 3,
  entries: [
    {
      version: "2.2.0",
      date: "2026-07-01",
      title: "Pebble 2.2.0",
      items: [
        { title: "Family plan", summary: "", kind: "new", areas: ["billing"] },
        {
          title: "Team check-ins",
          summary: "",
          kind: "new",
          areas: ["teams"],
          roles: ["coach"],
        },
        { title: "Faster start", summary: "", kind: "improved" },
        {
          title: "Streak freeze",
          summary: "",
          kind: "new",
          areas: ["streaks", "teams"],
          roles: ["member", "coach"],
        },
      ],
    },
    {
      version: "2.1.0",
      date: "2026-06-01",
      title: "Pebble 2.1.0",
      items: [{ title: "Invoices by email", summary: "", kind: "new", areas: ["billing"] }],
    },
    {
      version: "2.0.0",
      date: "2026-05-04",
      title: "Pebble 2.0.0",
      items: [
        { title: "Streak levels", summary: "", kind: "new", areas: ["streaks"] },
        { title: "Coach notes", summary: "", kind: "new", roles: ["coach"] },
      ],
    },
  ],
};

describe("each person's news by role", () => {
  const sent: string[] = [];
  const realXhr = globalThis.XMLHttpRequest;
  const realBeacon = navigator.sendBeacon;
  const realWebSocket = globalThis.WebSocket;
  const realImageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  type Api = { WhatsNew: { mount: (el: Element, o: object) => HTMLElement } };
  const api = () => (window as unknown as Api).WhatsNew;

  beforeEach(() => {
    feed = ROLES_FEED;
    sent.length = 0;
    // Every other way a page can send something is a trap that records it.
    globalThis.XMLHttpRequest = class {
      constructor() {
        sent.push("XMLHttpRequest");
      }
    } as unknown as typeof XMLHttpRequest;
    navigator.sendBeacon = () => {
      sent.push("sendBeacon");
      return true;
    };
    globalThis.WebSocket = class {
      constructor() {
        sent.push("WebSocket");
      }
    } as unknown as typeof WebSocket;
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true,
      set: () => void sent.push("img"),
      get: () => "",
    });
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = realXhr;
    navigator.sendBeacon = realBeacon;
    globalThis.WebSocket = realWebSocket;
    if (realImageSrc) Object.defineProperty(HTMLImageElement.prototype, "src", realImageSrc);
  });

  async function settle() {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function mounted(options: Record<string, unknown>) {
    const host = document.createElement("div");
    document.body.append(host);
    const widget = api().mount(host, { src: SRC, ...options });
    await settle();
    const root = widget.shadowRoot as ShadowRoot;
    (root.querySelector("button") as HTMLButtonElement).click();
    return { widget, panel: root.querySelector(".panel") as HTMLElement };
  }

  it("puts the news for the given role first, keeping the rest in order", async () => {
    const { panel } = await mounted({ role: "coach" });
    expect(shown(panel)).toEqual([
      ["Team check-ins", "Streak freeze", "Family plan", "Faster start"],
      ["Invoices by email"],
      ["Coach notes", "Streak levels"],
    ]);
  });

  it("shows only that news with only, leaving out a release with none", async () => {
    const { panel } = await mounted({ role: "member", only: true });
    expect(shown(panel)).toEqual([["Streak freeze"]]);
  });

  it("matches an item touching the areas or carrying the role", async () => {
    const { panel } = await mounted({ areas: ["billing"], role: "member", only: true });
    expect(shown(panel)).toEqual([["Family plan", "Streak freeze"], ["Invoices by email"]]);
  });

  it("reads the role from the reader-role attribute, and shows everything with none", async () => {
    const { panel, host, button } = await mount({ src: SRC, "reader-role": "coach", only: "" });
    expect(host.getAttribute("role")).toBeNull();
    button.click();
    expect(shown(panel)).toEqual([["Team check-ins", "Streak freeze"], ["Coach notes"]]);
    host.removeAttribute("reader-role");
    host.removeAttribute("only");
    expect(shown(panel)).toEqual([
      ["Family plan", "Team check-ins", "Faster start", "Streak freeze"],
      ["Invoices by email"],
      ["Streak levels", "Coach notes"],
    ]);
  });

  it("keeps the feed's order with no role, and an empty role is none", async () => {
    const { panel } = await mounted({ role: "" });
    expect(shown(panel)[0]).toEqual([
      "Family plan",
      "Team check-ins",
      "Faster start",
      "Streak freeze",
    ]);
  });

  it("leaves the element's ARIA role alone, keeping the reader's role as readerRole", async () => {
    const { widget, panel } = await mounted({ role: "coach", only: true });
    const element = widget as HTMLElement & { readerRole: string };
    expect(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(widget), "role")).toBeUndefined();
    expect(element.readerRole).toBe("coach");
    expect(widget.getAttribute("role")).toBeNull();
    // A framework setting `role` as a property or attribute sets the ARIA role, not the filter.
    widget.setAttribute("role", "region");
    (widget as unknown as { role: string }).role = "region";
    expect(widget.getAttribute("role")).toBe("region");
    expect(element.readerRole).toBe("coach");
    expect(shown(panel)).toEqual([["Team check-ins", "Streak freeze"], ["Coach notes"]]);
    element.readerRole = "member";
    expect(shown(panel)).toEqual([["Streak freeze"]]);
    expect(widget.getAttribute("role")).toBe("region");
  });

  it("never matches an item without roles, as in a version 2 file", async () => {
    feed = AREAS_FEED;
    const { widget } = await mounted({ role: "coach", only: true });
    expect(widget.hidden).toBe(true);
  });

  it("makes no request beyond the one feed read, whatever the role", async () => {
    const { widget } = await mounted({ role: "coach", only: true });
    expect(requests).toEqual([
      { url: SRC, init: { credentials: "omit", referrerPolicy: "no-referrer" } },
    ]);
    expect(requests[0]?.url).not.toContain("coach");
    // Changing the role sorts again from the feed already read.
    api().mount(widget, { role: "member" });
    widget.setAttribute("reader-role", "coach");
    await settle();
    expect(shown(widget.shadowRoot?.querySelector(".panel") as HTMLElement)).toEqual([
      ["Streak freeze"],
    ]);
    expect(requests).toHaveLength(1);
    expect(sent).toEqual([]);
    // Nothing about the person is kept either: only the last version seen, as before.
    expect(Object.keys(localStorage)).toEqual([KEY]);
  });
});
