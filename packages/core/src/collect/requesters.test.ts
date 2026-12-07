// SPDX-License-Identifier: Apache-2.0
import type { CollectedChange } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { cleanRequester, MAX_REQUESTERS_PER_CHANGE, takeRequesters } from "./requesters";

function ticket(id: string, requesters?: unknown[]): CollectedChange {
  return {
    id,
    source: "linear",
    title: `Ticket ${id}`,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    ...(requesters === undefined ? {} : { requesters: requesters as never }),
  };
}

describe("cleanRequester", () => {
  it("keeps an email only when it parses as one, never fixed up", () => {
    expect(cleanRequester({ name: "Dana", email: "dana@pebble-customer.example.com" })).toEqual({
      name: "Dana",
      email: "dana@pebble-customer.example.com",
    });
    expect(cleanRequester({ name: "Dana", email: "dana at pebble" })).toEqual({ name: "Dana" });
    expect(cleanRequester({ name: "Dana", email: "dana@" })).toEqual({ name: "Dana" });
    expect(cleanRequester({ email: "not an email" })).toBeUndefined();
  });

  it("trims, removes control characters, caps, and drops a leading @ on a handle", () => {
    expect(cleanRequester({ name: "  Acme\u0000 Gyms\u202e\n", handle: "@@kim" })).toEqual({
      name: "Acme Gyms",
      handle: "kim",
    });
    expect(cleanRequester({ name: "x".repeat(500) })?.name).toHaveLength(200);
    expect(cleanRequester({ name: " ", handle: "" })).toBeUndefined();
    expect(cleanRequester("Dana")).toBeUndefined();
    expect(cleanRequester(null)).toBeUndefined();
  });
});

describe("takeRequesters", () => {
  const changes = [
    ticket("ticket:linear:PEB-12", [
      { name: "Acme Gyms" },
      { name: "acme gyms" },
      { email: "nobody" },
    ]),
    ticket("ticket:linear:PEB-13"),
  ];

  it("takes requesters off every change and keeps them by change id when asked", () => {
    const taken = takeRequesters(changes, true);
    for (const change of taken.changes) expect(Object.hasOwn(change, "requesters")).toBe(false);
    expect([...taken.requesters]).toEqual([
      ["ticket:linear:PEB-12", { source: "linear", requesters: [{ name: "Acme Gyms" }] }],
    ]);
    // The input is not changed.
    expect(changes[0]?.requesters).toHaveLength(3);
  });

  it("drops them when not asked", () => {
    const taken = takeRequesters(changes, false);
    expect(taken.requesters.size).toBe(0);
    expect(JSON.stringify(taken.changes)).not.toContain("Acme");
  });

  it("keeps at most a fixed number per change", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ handle: `person${i}` }));
    const taken = takeRequesters([ticket("ticket:github:31", many)], true);
    expect(taken.requesters.get("ticket:github:31")?.requesters).toHaveLength(
      MAX_REQUESTERS_PER_CHANGE,
    );
  });
});
