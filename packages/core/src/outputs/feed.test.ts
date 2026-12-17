// SPDX-License-Identifier: Apache-2.0
import { WhatsNew } from "@justshipped/sdk";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { describe, expect, it } from "vitest";
import {
  escapeXml,
  type FeedEntry,
  renderAtom,
  renderWhatsNewJson,
  rolesOf,
  whatsNewItem,
} from "./feed";

const TRICKY = `Fix <b>bold</b> & "quotes" 'here' ]]> 👨‍👩‍👧‍👦`;

const entries: FeedEntry[] = [
  {
    version: "1.2.0",
    date: "2026-05-04",
    title: `Pebble 1.2.0: ${TRICKY}`,
    items: [
      { title: TRICKY, summary: "Miss a day <without> losing & your streak.", kind: "new" },
      { title: "Faster check-ins\u0000\u0008", summary: "", kind: "improved" },
    ],
    url: "https://pebble.example.com/changelog?v=1.2.0&lang=en",
  },
  {
    version: "1.1.0 beta/1 <&>",
    date: "2026-04-01",
    title: "Pebble 1.1.0",
    items: [],
  },
];

const options = { app: `Pebble <&"'>`, site: "https://pebble.example.com/?a=1&b=2" };

function parse(xml: string) {
  expect(XMLValidator.validate(xml)).toBe(true);
  return new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: false }).parse(
    xml,
  ).feed;
}

describe("renderWhatsNewJson", () => {
  it("writes the documented shape", () => {
    const json = renderWhatsNewJson(entries);
    expect(json.endsWith("}\n")).toBe(true);
    expect(WhatsNew.parse(JSON.parse(json))).toEqual({ schemaVersion: 3, entries });
    expect(JSON.parse(renderWhatsNewJson([]))).toEqual({ schemaVersion: 3, entries: [] });
  });

  it("rejects a link that is not http or https", () => {
    const bad = { ...entries[1], url: "javascript:alert(1)" } as FeedEntry;
    expect(() => renderWhatsNewJson([bad])).toThrow();
    expect(() => renderAtom([bad], options)).toThrow();
  });

  it("rejects a date that is not YYYY-MM-DD", () => {
    expect(() => renderWhatsNewJson([{ ...entries[1], date: "May 4" } as FeedEntry])).toThrow();
  });
});

describe("whatsNewItem", () => {
  const areas = {
    billing: { roles: [] },
    teams: { roles: ["coach"] },
    streaks: { roles: ["member", "coach"] },
  };

  it("carries the roles of the item's areas, in config order, each once", () => {
    const item = { title: "Streak freeze", summary: "", kind: "new" as const };
    expect(whatsNewItem({ ...item, areas: ["streaks", "teams"] }, areas)).toEqual({
      ...item,
      areas: ["streaks", "teams"],
      roles: ["coach", "member"],
    });
    expect(whatsNewItem({ ...item, areas: ["billing"] }, areas)).toEqual({
      ...item,
      areas: ["billing"],
    });
    expect(whatsNewItem({ ...item, areas: ["streaks"] })).toEqual({ ...item, areas: ["streaks"] });
    expect(whatsNewItem(item, areas)).toEqual(item);
  });

  it("reads roles only from the config, never an area it does not list", () => {
    expect(rolesOf(["unknown", "teams"], areas)).toEqual(["coach"]);
    expect(rolesOf(["toString", "__proto__"], areas)).toEqual([]);
    expect(rolesOf(undefined, areas)).toEqual([]);
  });

  it("writes the roles into whats-new.json", () => {
    const item = whatsNewItem(
      { title: "Team check-ins", summary: "", kind: "new", areas: ["teams"] },
      areas,
    );
    const json = renderWhatsNewJson([
      { version: "2.2.0", date: "2026-07-01", title: "Pebble 2.2.0", items: [item] },
    ]);
    expect(JSON.parse(json).entries[0].items[0].roles).toEqual(["coach"]);
  });
});

describe("renderAtom", () => {
  it("parses as XML and round-trips titles with <, &, and quotes", () => {
    const xml = renderAtom(entries, options);
    const feed = parse(xml);
    expect(feed["@_xmlns"]).toBe("http://www.w3.org/2005/Atom");
    expect(feed.title).toBe(options.app);
    expect(feed.author.name).toBe(options.app);
    expect(feed.updated).toBe("2026-05-04T00:00:00Z");
    expect(feed.link["@_href"]).toBe(options.site);
    expect(feed.entry).toHaveLength(2);
    expect(feed.entry[0].title).toBe(`Pebble 1.2.0: ${TRICKY}`);
    expect(feed.entry[0].updated).toBe("2026-05-04T00:00:00Z");
    expect(feed.entry[0].link["@_href"]).toBe(entries[0]?.url);
    expect(feed.entry[0].content["#text"]).toBe(
      `- ${TRICKY}: Miss a day <without> losing & your streak.\n- Faster check-ins`,
    );
    expect(feed.entry[1].link).toBeUndefined();
  });

  it("escapes markup characters in the raw output", () => {
    const xml = renderAtom(entries, options);
    expect(xml).toContain("Fix &lt;b&gt;bold&lt;/b&gt; &amp; &quot;quotes&quot; &apos;here&apos;");
    expect(xml).toContain('href="https://pebble.example.com/changelog?v=1.2.0&amp;lang=en"');
    expect(xml).not.toContain("<b>");
    expect(xml).not.toContain("\u0000");
    expect(xml).not.toContain("\u0008");
  });

  it("gives stable tag: ids taken from the site", () => {
    const feed = parse(renderAtom(entries, options));
    expect(feed.id).toBe("tag:pebble.example.com,2026-01-01:whats-new");
    expect(feed.entry[0].id).toBe("tag:pebble.example.com,2026-01-01:whats-new:1.2.0");
    expect(feed.entry[1].id).toBe(
      "tag:pebble.example.com,2026-01-01:whats-new:1.1.0%20beta%2F1%20%3C%26%3E",
    );
    expect(renderAtom(entries, options)).toBe(renderAtom(entries, options));
  });

  it("falls back to the app name for ids when there is no usable site", () => {
    for (const site of [undefined, "not a url"]) {
      const xml = renderAtom(entries, { app: "Pebble Habits!", site });
      const feed = parse(xml);
      expect(feed.id).toBe("tag:pebble-habits.invalid,2026-01-01:whats-new");
      expect(feed.entry[0].id).toBe("tag:pebble-habits.invalid,2026-01-01:whats-new:1.2.0");
      expect(xml).toBe(renderAtom(entries, { app: "Pebble Habits!", site }));
    }
  });

  it("renders a valid empty feed", () => {
    const feed = parse(renderAtom([], { app: "Pebble" }));
    expect(feed.updated).toBe("1970-01-01T00:00:00Z");
    expect(feed.entry).toBeUndefined();
    expect(feed.link).toBeUndefined();
  });
});

describe("escapeXml", () => {
  it("drops characters XML cannot carry", () => {
    expect(escapeXml("a\u0000b\u000bc\ud800d￾e\tf\n")).toBe("abcde\tf\n");
  });
});
